// Supabase Edge Function: admin-manage-staff
// Company Admin / Owner Only: Seat-cap safe STAFF_SIMPLE provisioning (Username + PIN/Basic Password),
// PIN resets, permission updates, and status toggling.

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

// Mirrored cleanly from src/lib/staff-auth.ts for STAFF_SIMPLE accounts only
function normalizeUsername(raw: string): string {
  const cleaned = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!/^[a-z0-9._-]{3,32}$/.test(cleaned)) {
    throw new Error('Username must be 3–32 characters using letters, numbers, dots, underscores, or hyphens.');
  }
  return cleaned;
}

function validateStaffPinOrPassword(raw: string): { valid: boolean; reason?: string; trimmed: string } {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.length < 4) {
    return {
      valid: false,
      reason: 'PIN or Password must be at least 4 characters long.',
      trimmed,
    };
  }
  if (trimmed.length > 64) {
    return {
      valid: false,
      reason: 'PIN or Password cannot exceed 64 characters.',
      trimmed,
    };
  }
  return { valid: true, trimmed };
}

function toSupabaseStaffPassword(raw: string): string {
  return `MasStaff1!#${String(raw ?? '').trim()}`;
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
    const storeId = String(body.storeId ?? body.store_id ?? '').trim();
    const action = String(body.action ?? 'CREATE').trim().toUpperCase();

    if (!storeId) {
      return jsonResponse({ error: 'storeId is required.' }, 400);
    }

    // Verify caller is an ACTIVE OWNER or COMPANY_ADMIN of storeId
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
    // ACTION 1: CREATE / INVITE STAFF (Username + 4+ char PIN/Password)
    // =========================================================================
    if (action === 'CREATE' || action === 'INVITE') {
      const fullName = String(body.fullName ?? body.full_name ?? body.name ?? '').trim();
      const rawUsername = String(body.username ?? '').trim();
      const rawSecret = String(body.pinOrPassword ?? body.pin_or_password ?? body.password ?? '');
      const rawEmail = String(body.email ?? '').trim().toLowerCase();
      const phone = String(body.phone ?? '').trim() || null;
      const requestedRole = String(body.role ?? body.membership_role ?? 'EMPLOYEE').trim().toUpperCase();
      const assignedRole = ['COMPANY_ADMIN', 'ACCOUNTANT', 'CASHIER', 'EMPLOYEE', 'MANAGER'].includes(requestedRole)
        ? requestedRole
        : 'EMPLOYEE';
      const permissionsJson = sanitizePermissions(
        (body.permissionsJson ?? body.permissions_json) as Record<string, unknown> | null | undefined
      );

      if (!fullName) {
        return jsonResponse({ error: 'Staff full name is required.' }, 400);
      }

      let username: string;
      try {
        username = normalizeUsername(rawUsername);
      } catch (uErr) {
        return jsonResponse({ error: (uErr as Error).message }, 400);
      }

      const secretCheck = validateStaffPinOrPassword(rawSecret);
      if (!secretCheck.valid) {
        return jsonResponse({ error: secretCheck.reason || 'Invalid PIN or password.' }, 400);
      }

      if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
        return jsonResponse(
          { error: 'Enter a valid email address or leave Email blank for Username-only login.' },
          400
        );
      }

      // Check case-insensitive username uniqueness in public.profiles (escape ILIKE wildcards)
      const escapedUsername = username.replace(/[\\%_]/g, '\\$&');
      const { data: existingUsernameRow } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .ilike('username', escapedUsername)
        .maybeSingle();

      if (existingUsernameRow) {
        return jsonResponse(
          { error: `Username '${username}' is already taken. Try adding a number or shop code.` },
          409
        );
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

      const email = rawEmail || `${username}@users.mas.local`;

      // Create dedicated Auth user for this STAFF_SIMPLE login
      const { data: createdUserRes, error: createUserErr } = await supabaseAdmin.auth.admin.createUser({
        email,
        password: toSupabaseStaffPassword(secretCheck.trimmed),
        email_confirm: true,
        user_metadata: {
          full_name: fullName,
          username,
          auth_mode: 'STAFF_SIMPLE',
          onboarding_completed: true,
        },
      });

      if (createUserErr || !createdUserRes?.user) {
        const errMsg = String(createUserErr?.message || 'Failed to create staff login.');
        const isConflict = /already|exists|registered/i.test(errMsg);
        return jsonResponse(
          {
            error: isConflict
              ? `An account with email '${email}' already exists. Leave Email blank for Username-only login or use a different email.`
              : errMsg,
          },
          isConflict ? 409 : 400
        );
      }

      const employeeUserId = createdUserRes.user.id;
      const rollbackUser = async () => {
        try {
          await supabaseAdmin.auth.admin.deleteUser(employeeUserId);
        } catch {
          // Best-effort cleanup on failed downstream writes
        }
      };

      const { error: profErr } = await supabaseAdmin.from('profiles').upsert(
        {
          id: employeeUserId,
          email,
          full_name: fullName,
          phone,
          username,
          auth_mode: 'STAFF_SIMPLE',
          onboarding_completed: true,
        },
        { onConflict: 'id' }
      );

      if (profErr) {
        await rollbackUser();
        const isDupUsername =
          profErr.code === '23505' || /idx_profiles_username_lower/i.test(profErr.message || '');
        return jsonResponse(
          {
            error: isDupUsername
              ? `Username '${username}' is already taken. Try adding a number or shop code.`
              : profErr.message || 'Failed to create staff profile.',
          },
          isDupUsername ? 409 : 400
        );
      }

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
        await rollbackUser();
        const msg = insErr.message || 'Seat cap or DB constraint rejected invitation.';
        return jsonResponse({ error: msg }, msg.includes('SEAT_CAP_REACHED') ? 409 : 400);
      }

      // Best-effort sync to legacy staff_members table for POS cashier switcher
      try {
        await supabaseAdmin.from('staff_members').insert({
          store_id: storeId,
          user_id: employeeUserId,
          name: fullName,
          username,
          email,
          phone,
          role: String(
            body.staff_role ??
              (assignedRole === 'COMPANY_ADMIN'
                ? 'OWNER'
                : assignedRole === 'ACCOUNTANT'
                  ? 'ACCOUNTANT'
                  : 'COUNTER_STAFF')
          ),
          is_active: true,
        });
      } catch {
        // Non-fatal: canonical staff record lives in profiles + user_stores
      }

      await supabaseAdmin.from('audit_logs').insert({
        store_id: storeId,
        user_id: caller.id,
        user_role: callerMembership.role,
        entity_name: 'user_stores',
        entity_id: insertedMembership.id,
        action: 'STAFF_CREATED',
        new_state: {
          actor_user_id: caller.id,
          member_user_id: employeeUserId,
          username,
          email,
          full_name: fullName,
          auth_mode: 'STAFF_SIMPLE',
          role: assignedRole,
          permissions_json: permissionsJson,
        },
      });

      return jsonResponse(
        {
          success: true,
          membership: insertedMembership,
          profile: {
            id: employeeUserId,
            username,
            full_name: fullName,
            email,
            auth_mode: 'STAFF_SIMPLE',
          },
        },
        200
      );
    }

    // =========================================================================
    // ACTION 2: RESET STAFF PIN / BASIC PASSWORD (Admin Reset)
    // =========================================================================
    if (action === 'RESET_PASSWORD') {
      const targetUserId = String(body.targetUserId ?? body.target_user_id ?? '').trim();
      const newSecret = String(body.newPinOrPassword ?? body.new_pin_or_password ?? body.password ?? '');

      if (!targetUserId) {
        return jsonResponse({ error: 'targetUserId is required.' }, 400);
      }

      const secretCheck = validateStaffPinOrPassword(newSecret);
      if (!secretCheck.valid) {
        return jsonResponse({ error: secretCheck.reason || 'Invalid PIN or password.' }, 400);
      }

      const { data: targetMembership, error: targetErr } = await supabaseAdmin
        .from('user_stores')
        .select('id, user_id, store_id, role, member_status')
        .eq('store_id', storeId)
        .eq('user_id', targetUserId)
        .maybeSingle();

      if (targetErr || !targetMembership) {
        return jsonResponse({ error: 'Target staff member does not belong to this store.' }, 404);
      }

      if (targetMembership.role === 'OWNER') {
        return jsonResponse({ error: 'Primary Store Owner credentials cannot be reset from team management.' }, 403);
      }

      const { data: targetAuthRes, error: targetAuthErr } = await supabaseAdmin.auth.admin.getUserById(targetUserId);
      if (targetAuthErr || !targetAuthRes?.user) {
        return jsonResponse({ error: 'Target authentication user not found.' }, 404);
      }

      if (targetAuthRes.user.app_metadata?.is_super_admin === true) {
        return jsonResponse({ error: 'Forbidden: Super Admin accounts cannot be modified here.' }, 403);
      }

      const { data: targetProfile } = await supabaseAdmin
        .from('profiles')
        .select('id, username, auth_mode')
        .eq('id', targetUserId)
        .maybeSingle();

      const isSimpleOrNonAdminStaff =
        targetProfile?.auth_mode === 'STAFF_SIMPLE' ||
        ['EMPLOYEE', 'CASHIER', 'ACCOUNTANT', 'MANAGER'].includes(String(targetMembership.role || '').toUpperCase());

      if (!isSimpleOrNonAdminStaff) {
        return jsonResponse(
          { error: 'Standard Company Admin passwords must be changed from their own Profile settings.' },
          403
        );
      }

      const { error: updPwErr } = await supabaseAdmin.auth.admin.updateUserById(targetUserId, {
        password: toSupabaseStaffPassword(secretCheck.trimmed),
      });
      if (updPwErr) {
        return jsonResponse({ error: updPwErr.message || 'Failed to update staff PIN / password.' }, 400);
      }

      if (targetProfile?.auth_mode !== 'STAFF_SIMPLE') {
        await supabaseAdmin
          .from('profiles')
          .update({ auth_mode: 'STAFF_SIMPLE', updated_at: new Date().toISOString() })
          .eq('id', targetUserId);
      }

      await supabaseAdmin.from('audit_logs').insert({
        store_id: storeId,
        user_id: caller.id,
        user_role: callerMembership.role,
        entity_name: 'profiles',
        entity_id: targetUserId,
        action: 'STAFF_PIN_RESET',
        new_state: {
          actor_user_id: caller.id,
          target_user_id: targetUserId,
          username: targetProfile?.username || null,
          target_role: targetMembership.role,
        },
      });

      return jsonResponse({ success: true, target_user_id: targetUserId }, 200);
    }

    // =========================================================================
    // ACTION 3: UPDATE_PERMISSIONS (OR ROLE PRESET ASSIGNMENT)
    // =========================================================================
    if (action === 'UPDATE_PERMISSIONS' || action === 'UPDATE_ROLE') {
      const targetUserId = String(body.targetUserId ?? body.target_user_id ?? '').trim();
      const targetMembershipId = String(body.membershipId ?? body.membership_id ?? '').trim();
      if (!targetUserId && !targetMembershipId) {
        return jsonResponse({ error: 'targetUserId or membership_id is required.' }, 400);
      }

      let q = supabaseAdmin.from('user_stores').select('*').eq('store_id', storeId);
      q = targetMembershipId ? q.eq('id', targetMembershipId) : q.eq('user_id', targetUserId);
      const { data: targetRow, error: targetErr } = await q.maybeSingle();

      if (targetErr || !targetRow) {
        return jsonResponse({ error: 'Target store member not found.' }, 404);
      }

      const nextPermissions = sanitizePermissions(
        (body.permissionsJson ?? body.permissions_json) as Record<string, unknown> | null | undefined
      );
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
    // ACTION 4: TOGGLE_STATUS (ACTIVE <-> SUSPENDED WITH SEAT-CAP CHECK ON REACTIVATE)
    // =========================================================================
    if (action === 'TOGGLE_STATUS') {
      const targetUserId = String(body.targetUserId ?? body.target_user_id ?? '').trim();
      const targetMembershipId = String(body.membershipId ?? body.membership_id ?? '').trim();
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
    // ACTION 5: REMOVE_ACCESS (Removes store membership without deleting auth.users)
    // =========================================================================
    if (action === 'REMOVE_ACCESS') {
      const targetUserId = String(body.targetUserId ?? body.target_user_id ?? '').trim();
      const targetMembershipId = String(body.membershipId ?? body.membership_id ?? '').trim();
      if (!targetUserId && !targetMembershipId) {
        return jsonResponse({ error: 'targetUserId or membership_id is required.' }, 400);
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
