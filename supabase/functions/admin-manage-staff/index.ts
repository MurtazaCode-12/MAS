// Supabase Edge Function: admin-manage-staff
// Company Admin / Owner Only: Seat-cap safe employee creation, permission updates, and status toggling.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.6';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const VALID_PERMISSION_KEYS = [
  'vouchers.create',
  'vouchers.edit',
  'vouchers.delete',
  'invoices.issue',
  'reports.view',
  'masters.manage',
  'exports.run',
] as const;

function sanitizePermissions(raw: Record<string, unknown> | undefined | null): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const key of VALID_PERMISSION_KEYS) {
    out[key] = Boolean(raw?.[key]);
  }
  return out;
}

function validateStrongPassword(password: string): string | null {
  if (!password || password.length < 10) {
    return 'Password must be at least 10 characters long.';
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    return 'Password must include uppercase, lowercase, number, and special character.';
  }
  return null;
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: 'Server missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY' }, 500);
    }

    const authHeader = req.headers.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return jsonResponse({ error: 'Missing Authorization bearer token' }, 401);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: callerRes, error: callerErr } = await supabaseAdmin.auth.getUser(token);
    if (callerErr || !callerRes?.user) {
      return jsonResponse({ error: 'Unauthorized caller JWT' }, 401);
    }
    const caller = callerRes.user;

    const body = await req.json();
    const storeId = String(body.store_id ?? '').trim();
    const action = String(body.action ?? 'INVITE').toUpperCase();

    if (!storeId) {
      return jsonResponse({ error: 'store_id is required.' }, 400);
    }

    // Verify caller is an ACTIVE OWNER or COMPANY_ADMIN of store_id
    const { data: callerMembership, error: memErr } = await supabaseAdmin
      .from('user_stores')
      .select('id, role, is_active, member_status')
      .eq('store_id', storeId)
      .eq('user_id', caller.id)
      .maybeSingle();

    if (
      memErr ||
      !callerMembership ||
      !callerMembership.is_active ||
      callerMembership.member_status !== 'ACTIVE' ||
      !['OWNER', 'COMPANY_ADMIN'].includes(callerMembership.role)
    ) {
      return jsonResponse({ error: 'Forbidden: Only an active Owner / Company Admin can manage staff.' }, 403);
    }

    // =========================================================================
    // ACTION 1: INVITE EMPLOYEE (WITH ATOMIC SEAT-CAP CHECK & ROLE PRESET)
    // =========================================================================
    if (action === 'INVITE') {
      const email = String(body.email ?? '').trim().toLowerCase();
      const fullName = String(body.full_name ?? body.name ?? '').trim();
      const password = String(body.password ?? '');
      const phone = String(body.phone ?? '').trim() || null;
      const requestedRole = String(body.role ?? 'EMPLOYEE').trim().toUpperCase();
      const assignedRole = ['COMPANY_ADMIN', 'ACCOUNTANT', 'CASHIER', 'EMPLOYEE', 'MANAGER'].includes(requestedRole)
        ? requestedRole
        : 'EMPLOYEE';
      const permissionsJson = sanitizePermissions(body.permissions_json);

      if (!email || !email.includes('@')) {
        return jsonResponse({ error: 'Valid employee email is required.' }, 400);
      }
      if (!fullName) {
        return jsonResponse({ error: 'Employee full name is required.' }, 400);
      }
      const pwErr = validateStrongPassword(password);
      if (pwErr) {
        return jsonResponse({ error: pwErr }, 400);
      }

      // Check atomic seat availability & store lifecycle state
      const { error: seatErr } = await supabaseAdmin.rpc('assert_seat_available', {
        p_store_id: storeId,
      });
      if (seatErr) {
        const msg = seatErr.message || 'Seat limit reached.';
        const status = msg.includes('SEAT_CAP_REACHED') ? 409 : 403;
        return jsonResponse({ error: msg }, status);
      }

      // Create or attach employee auth user
      let employeeUserId: string | null = null;
      const { data: createdUserRes, error: createUserErr } = await supabaseAdmin.auth.admin.createUser({
        email,
        password: password || crypto.randomUUID(),
        email_confirm: true,
        user_metadata: { full_name: fullName, onboarding_completed: true },
      });

      if (createdUserRes?.user) {
        employeeUserId = createdUserRes.user.id;
      } else if (createUserErr) {
        const msg = String(createUserErr.message || '').toLowerCase();
        if (msg.includes('already') || msg.includes('exists') || msg.includes('registered')) {
          const { data: listRes } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
          const match = (listRes?.users || []).find((u) => (u.email || '').toLowerCase() === email);
          if (!match) {
            return jsonResponse({ error: `Account for ${email} exists but could not be resolved.` }, 409);
          }
          employeeUserId = match.id;
        } else {
          return jsonResponse({ error: `Failed to create employee login: ${createUserErr.message}` }, 400);
        }
      }

      if (!employeeUserId) {
        return jsonResponse({ error: 'Could not resolve employee user ID.' }, 500);
      }

      // Prevent duplicate membership in same store
      const { data: existingMember } = await supabaseAdmin
        .from('user_stores')
        .select('id, member_status')
        .eq('store_id', storeId)
        .eq('user_id', employeeUserId)
        .maybeSingle();

      if (existingMember) {
        return jsonResponse({ error: 'This user is already a member of this store.' }, 409);
      }

      await supabaseAdmin.from('profiles').upsert(
        { id: employeeUserId, email, full_name: fullName, phone, onboarding_completed: true },
        { onConflict: 'id' }
      );

      const { data: insertedMembership, error: insErr } = await supabaseAdmin
        .from('user_stores')
        .insert({
          user_id: employeeUserId,
          store_id: storeId,
          role: assignedRole,
          is_active: true,
          member_status: 'ACTIVE',
          permissions_json: permissionsJson,
          invited_by: caller.id,
        })
        .select('*')
        .single();

      if (insErr) {
        const msg = insErr.message || 'Seat cap or DB constraint rejected invitation.';
        return jsonResponse({ error: msg }, msg.includes('SEAT_CAP_REACHED') ? 409 : 400);
      }

      // Sync optional POS staff_members record for cashier switcher
      const usernameBase = email.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16) || 'staff';
      await supabaseAdmin.from('staff_members').insert({
        store_id: storeId,
        user_id: employeeUserId,
        name: fullName,
        username: `${usernameBase}_${Math.floor(100 + Math.random() * 900)}`,
        email,
        phone,
        role: String(body.staff_role ?? (assignedRole === 'COMPANY_ADMIN' ? 'OWNER' : assignedRole === 'ACCOUNTANT' ? 'ACCOUNTANT' : 'COUNTER_STAFF')),
        is_active: true,
      });

      await supabaseAdmin.from('audit_logs').insert({
        store_id: storeId,
        user_id: caller.id,
        user_role: callerMembership.role,
        entity_name: 'user_stores',
        entity_id: insertedMembership.id,
        action: 'MEMBER_INVITED',
        new_state: {
          actor_user_id: caller.id,
          member_user_id: employeeUserId,
          email,
          full_name: fullName,
          role: assignedRole,
          permissions_json: permissionsJson,
        },
      });

      return jsonResponse({ success: true, membership: insertedMembership }, 200);
    }

    // =========================================================================
    // ACTION 2: UPDATE_PERMISSIONS (OR ROLE PRESET ASSIGNMENT)
    // =========================================================================
    if (action === 'UPDATE_PERMISSIONS' || action === 'UPDATE_ROLE') {
      const targetUserId = String(body.target_user_id ?? '').trim();
      const targetMembershipId = String(body.membership_id ?? '').trim();
      if (!targetUserId && !targetMembershipId) {
        return jsonResponse({ error: 'target_user_id or membership_id is required.' }, 400);
      }

      let q = supabaseAdmin.from('user_stores').select('*').eq('store_id', storeId);
      q = targetMembershipId ? q.eq('id', targetMembershipId) : q.eq('user_id', targetUserId);
      const { data: targetRow, error: targetErr } = await q.maybeSingle();

      if (targetErr || !targetRow) {
        return jsonResponse({ error: 'Target store member not found.' }, 404);
      }

      const nextPermissions = sanitizePermissions(body.permissions_json);
      const reqRole = body.role ? String(body.role).trim().toUpperCase() : null;
      let nextRole = targetRow.role;
      if (reqRole && ['COMPANY_ADMIN', 'ACCOUNTANT', 'CASHIER', 'EMPLOYEE', 'MANAGER'].includes(reqRole)) {
        if (targetRow.role === 'OWNER') {
          return jsonResponse({ error: 'Cannot change the store Owner role preset.' }, 400);
        }
        if (targetRow.user_id === caller.id && reqRole !== 'COMPANY_ADMIN') {
          return jsonResponse({ error: 'You cannot demote your own Company Admin role.' }, 400);
        }
        nextRole = reqRole;
      }

      const { data: updated, error: updErr } = await supabaseAdmin
        .from('user_stores')
        .update({
          role: nextRole,
          permissions_json: nextPermissions,
          updated_at: new Date().toISOString(),
        })
        .eq('id', targetRow.id)
        .eq('store_id', storeId)
        .select('*')
        .single();

      if (updErr) {
        return jsonResponse({ error: updErr.message }, 400);
      }

      if (body.staff_role) {
        await supabaseAdmin
          .from('staff_members')
          .update({ role: String(body.staff_role), updated_at: new Date().toISOString() })
          .eq('store_id', storeId)
          .eq('user_id', targetRow.user_id);
      }

      await supabaseAdmin.from('audit_logs').insert({
        store_id: storeId,
        user_id: caller.id,
        user_role: callerMembership.role,
        entity_name: 'user_stores',
        entity_id: targetRow.id,
        action: 'MEMBER_PERMISSIONS_UPDATED',
        previous_state: { role: targetRow.role, permissions_json: targetRow.permissions_json },
        new_state: {
          actor_user_id: caller.id,
          role: nextRole,
          permissions_json: nextPermissions,
          target_user_id: targetRow.user_id,
        },
      });

      return jsonResponse({ success: true, membership: updated }, 200);
    }

    // =========================================================================
    // ACTION 3: TOGGLE_STATUS (ACTIVE <-> SUSPENDED WITH SEAT-CAP CHECK ON REACTIVATE)
    // =========================================================================
    if (action === 'TOGGLE_STATUS') {
      const targetUserId = String(body.target_user_id ?? '').trim();
      const targetMembershipId = String(body.membership_id ?? '').trim();
      const nextStatus = String(body.member_status ?? '').toUpperCase();

      if (!['ACTIVE', 'SUSPENDED'].includes(nextStatus)) {
        return jsonResponse({ error: 'member_status must be ACTIVE or SUSPENDED.' }, 400);
      }

      let q = supabaseAdmin.from('user_stores').select('*').eq('store_id', storeId);
      q = targetMembershipId ? q.eq('id', targetMembershipId) : q.eq('user_id', targetUserId);
      const { data: targetRow, error: targetErr } = await q.maybeSingle();

      if (targetErr || !targetRow) {
        return jsonResponse({ error: 'Target store member not found.' }, 404);
      }

      if (targetRow.user_id === caller.id && nextStatus === 'SUSPENDED') {
        return jsonResponse({ error: 'You cannot suspend your own Owner / Company Admin membership.' }, 400);
      }
      if (targetRow.role === 'OWNER' && nextStatus === 'SUSPENDED') {
        return jsonResponse({ error: 'The primary Store Owner account cannot be suspended.' }, 400);
      }

      if (nextStatus === 'ACTIVE' && targetRow.member_status !== 'ACTIVE') {
        const { error: seatErr } = await supabaseAdmin.rpc('assert_seat_available', {
          p_store_id: storeId,
        });
        if (seatErr) {
          const msg = seatErr.message || 'Seat cap reached.';
          return jsonResponse({ error: msg }, msg.includes('SEAT_CAP_REACHED') ? 409 : 403);
        }
      }

      const { data: updated, error: updErr } = await supabaseAdmin
        .from('user_stores')
        .update({
          member_status: nextStatus,
          is_active: nextStatus === 'ACTIVE',
          updated_at: new Date().toISOString(),
        })
        .eq('id', targetRow.id)
        .eq('store_id', storeId)
        .select('*')
        .single();

      if (updErr) {
        const msg = updErr.message || 'Failed to update status.';
        return jsonResponse({ error: msg }, msg.includes('SEAT_CAP_REACHED') ? 409 : 400);
      }

      // Sync linked staff_members record if any
      await supabaseAdmin
        .from('staff_members')
        .update({ is_active: nextStatus === 'ACTIVE', updated_at: new Date().toISOString() })
        .eq('store_id', storeId)
        .eq('user_id', targetRow.user_id);

      await supabaseAdmin.from('audit_logs').insert({
        store_id: storeId,
        user_id: caller.id,
        user_role: callerMembership.role,
        entity_name: 'user_stores',
        entity_id: targetRow.id,
        action: nextStatus === 'SUSPENDED' ? 'MEMBER_SUSPENDED' : 'MEMBER_REACTIVATED',
        previous_state: { member_status: targetRow.member_status, is_active: targetRow.is_active },
        new_state: {
          actor_user_id: caller.id,
          member_status: nextStatus,
          is_active: nextStatus === 'ACTIVE',
          target_user_id: targetRow.user_id,
        },
      });

      return jsonResponse({ success: true, membership: updated }, 200);
    }

    // =========================================================================
    // ACTION 4: REMOVE_ACCESS (Removes store membership without deleting auth.users)
    // =========================================================================
    if (action === 'REMOVE_ACCESS') {
      const targetUserId = String(body.target_user_id ?? '').trim();
      const targetMembershipId = String(body.membership_id ?? '').trim();
      if (!targetUserId && !targetMembershipId) {
        return jsonResponse({ error: 'target_user_id or membership_id is required.' }, 400);
      }

      let q = supabaseAdmin.from('user_stores').select('*').eq('store_id', storeId);
      q = targetMembershipId ? q.eq('id', targetMembershipId) : q.eq('user_id', targetUserId);
      const { data: targetRow, error: targetErr } = await q.maybeSingle();

      if (targetErr || !targetRow) {
        return jsonResponse({ error: 'Target store member not found.' }, 404);
      }
      if (targetRow.user_id === caller.id) {
        return jsonResponse({ error: 'You cannot remove your own access from this store.' }, 400);
      }
      if (targetRow.role === 'OWNER') {
        return jsonResponse({ error: 'Store Owner access cannot be removed.' }, 400);
      }

      const { error: delErr } = await supabaseAdmin
        .from('user_stores')
        .delete()
        .eq('id', targetRow.id)
        .eq('store_id', storeId);

      if (delErr) {
        return jsonResponse({ error: delErr.message || 'Failed to remove store access.' }, 400);
      }

      await supabaseAdmin
        .from('staff_members')
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq('store_id', storeId)
        .eq('user_id', targetRow.user_id);

      await supabaseAdmin.from('audit_logs').insert({
        store_id: storeId,
        user_id: caller.id,
        user_role: callerMembership.role,
        entity_name: 'user_stores',
        entity_id: targetRow.id,
        action: 'MEMBER_REMOVED',
        previous_state: { role: targetRow.role, member_status: targetRow.member_status },
        new_state: {
          actor_user_id: caller.id,
          removed_user_id: targetRow.user_id,
          role: targetRow.role,
        },
      });

      return jsonResponse({ success: true, removed_id: targetRow.id }, 200);
    }

    return jsonResponse({ error: `Unsupported action: ${action}` }, 400);
  } catch (err) {
    return jsonResponse({ error: (err as Error)?.message || 'Internal staff management error' }, 500);
  }
});
