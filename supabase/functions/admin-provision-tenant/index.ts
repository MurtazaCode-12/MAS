// Supabase Edge Function: admin-provision-tenant
// Super Admin Only: Zero-Rate-Limit tenant & owner creation using service_role on server.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.6';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const FULL_OWNER_PERMISSIONS = {
  'vouchers.create': true,
  'vouchers.edit': true,
  'vouchers.delete': true,
  'invoices.issue': true,
  'reports.view': true,
  'masters.manage': true,
  'exports.run': true,
};

function getCurrentIndianFY(d = new Date()): string {
  const month = d.getUTCMonth() + 1;
  const year = d.getUTCFullYear();
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `${String(startYear).slice(-2)}-${endShort}`;
}

function buildStoreCode(companyName: string): string {
  const slug = companyName
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6)
    .padEnd(3, 'X');
  const suffix = Math.floor(1000 + Math.random() * 9000);
  return `${slug}-${suffix}`;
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
    return { valid: false, reason: 'PIN or Password must be at least 4 characters long.', trimmed };
  }
  if (trimmed.length > 64) {
    return { valid: false, reason: 'PIN or Password cannot exceed 64 characters.', trimmed };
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
    if (
      caller.app_metadata?.is_super_admin !== true ||
      String(caller.email || '').trim().toLowerCase() !== 'murtaza@mcodes.tech'
    ) {
      return jsonResponse({ error: 'Forbidden: Super Admin privilege required.' }, 403);
    }

    const body = await req.json();
    const companyName = String(body.company_name ?? body.name ?? '').trim();
    const ownerName = String(body.owner_name ?? '').trim();
    const rawUsername = String(body.owner_username ?? body.username ?? '').trim();
    let cleanUsername: string | null = null;
    if (rawUsername) {
      try {
        cleanUsername = normalizeUsername(rawUsername);
      } catch (uErr: unknown) {
        return jsonResponse({ error: uErr instanceof Error ? uErr.message : 'Invalid username.' }, 400);
      }
    }
    let ownerEmail = String(body.owner_email ?? '').trim().toLowerCase();
    if (!ownerEmail && cleanUsername) {
      ownerEmail = `${cleanUsername}@users.mas.local`;
    }
    const ownerPassword = String(body.owner_password ?? '');
    const ownerPhone = String(body.owner_phone ?? body.phone ?? '').trim() || null;
    const isSimpleAuth =
      String(body.auth_mode ?? '').toUpperCase() === 'STAFF_SIMPLE' || Boolean(cleanUsername);

    if (!companyName) {
      return jsonResponse({ error: 'Company Name is required.' }, 400);
    }
    if (!ownerEmail || !ownerEmail.includes('@')) {
      return jsonResponse({ error: 'Valid Owner Username or Email is required.' }, 400);
    }

    let authPasswordForSupabase = ownerPassword;
    if (isSimpleAuth) {
      const pinCheck = validateStaffPinOrPassword(ownerPassword);
      if (!pinCheck.valid) {
        return jsonResponse({ error: pinCheck.reason || 'PIN or Password must be at least 4 characters.' }, 400);
      }
      authPasswordForSupabase = toSupabaseStaffPassword(pinCheck.trimmed);
    } else {
      const pwErr = validateStrongPassword(ownerPassword);
      if (pwErr) {
        return jsonResponse({ error: pwErr }, 400);
      }
    }

    const planCode = ['STARTER', 'STANDARD', 'PRO', 'ENTERPRISE'].includes(String(body.plan_code || '').toUpperCase())
      ? String(body.plan_code).toUpperCase()
      : 'STANDARD';

    const billingCycle = ['MONTHLY', 'YEARLY', 'NONE'].includes(String(body.billing_cycle || '').toUpperCase())
      ? String(body.billing_cycle).toUpperCase()
      : 'YEARLY';

    const licenseStatus = ['PENDING_ONBOARDING', 'ACTIVE'].includes(String(body.license_status || '').toUpperCase())
      ? String(body.license_status).toUpperCase()
      : 'PENDING_ONBOARDING';

    const maxUsers = Math.max(1, Number.parseInt(String(body.max_users ?? 3), 10) || 3);
    const oneTimePaidPaise = Math.max(0, Math.round(Number(body.one_time_paid_amount_paise ?? 0)));
    const oneTimePaidAt = oneTimePaidPaise > 0 ? (body.one_time_paid_at || new Date().toISOString()) : null;

    const subscriptionExpiresAt = body.subscription_expires_at
      ? new Date(String(body.subscription_expires_at)).toISOString()
      : null;

    let graceUntil: string | null = null;
    if (body.grace_until) {
      graceUntil = new Date(String(body.grace_until)).toISOString();
    } else if (subscriptionExpiresAt && Number(body.grace_days ?? 0) > 0) {
      const g = new Date(subscriptionExpiresAt);
      g.setUTCDate(g.getUTCDate() + Number(body.grace_days));
      graceUntil = g.toISOString();
    }

    // 1. Create or attach Owner Auth User (bypasses public signup & email rate limits)
    let ownerUserId: string | null = null;
    let createdNewUserId: string | null = null;
    let attachedExistingUser = false;

    const { data: createdUserRes, error: createUserErr } = await supabaseAdmin.auth.admin.createUser({
      email: ownerEmail,
      password: authPasswordForSupabase || crypto.randomUUID(),
      email_confirm: true,
      user_metadata: {
        full_name: ownerName || companyName,
        ...(cleanUsername ? { username: cleanUsername } : {}),
        ...(isSimpleAuth ? { auth_mode: 'STAFF_SIMPLE' } : {}),
      },
    });

    if (createdUserRes?.user) {
      ownerUserId = createdUserRes.user.id;
      createdNewUserId = createdUserRes.user.id;
    } else if (createUserErr) {
      const msg = String(createUserErr.message || '').toLowerCase();
      if (msg.includes('already') || msg.includes('exists') || msg.includes('registered')) {
        const { data: listRes, error: listErr } = await supabaseAdmin.auth.admin.listUsers({
          page: 1,
          perPage: 1000,
        });
        if (listErr) {
          return jsonResponse({ error: `Failed to locate existing user: ${listErr.message}` }, 400);
        }
        const match = (listRes?.users || []).find((u) => (u.email || '').toLowerCase() === ownerEmail);
        if (!match) {
          return jsonResponse({ error: `User ${ownerEmail} exists but could not be resolved.` }, 409);
        }
        ownerUserId = match.id;
        attachedExistingUser = true;
      } else {
        return jsonResponse({ error: `Failed to create owner auth account: ${createUserErr.message}` }, 400);
      }
    }

    if (!ownerUserId) {
      return jsonResponse({ error: 'Unable to resolve owner Auth user ID.' }, 500);
    }

    // Rollback helper to ensure zero orphan Auth users if atomic Postgres provisioning fails
    const rollbackCreatedAuthUser = async () => {
      if (createdNewUserId) {
        try {
          await supabaseAdmin.auth.admin.deleteUser(createdNewUserId);
        } catch (delErr) {
          console.error('[admin-provision-tenant] Rollback deleteUser failed:', delErr);
        }
      }
    };

    try {
      await supabaseAdmin.from('profiles').upsert(
        {
          id: ownerUserId,
          email: ownerEmail,
          full_name: ownerName || companyName,
          phone: ownerPhone,
          ...(cleanUsername ? { username: cleanUsername } : {}),
          auth_mode: isSimpleAuth ? 'STAFF_SIMPLE' : 'STANDARD',
          onboarding_completed: licenseStatus === 'ACTIVE',
        },
        { onConflict: 'id' }
      );

      // 2. Atomic PostgreSQL store + settings + COA + sequences + Godown + Counter Party + Owner link + Audit Log
      const gstinClean = String(body.gstin ?? '').trim().toUpperCase() || null;
      const stateCode = gstinClean && gstinClean.length >= 2
        ? gstinClean.slice(0, 2)
        : String(body.state_code ?? '27').trim() || '27';

      const rpcPayload = {
        actor_user_id: caller.id,
        owner_user_id: ownerUserId,
        code: String(body.code ?? '').trim().toUpperCase() || buildStoreCode(companyName),
        company_name: companyName,
        legal_name: String(body.legal_name ?? companyName).trim(),
        trade_name: String(body.trade_name ?? companyName).trim(),
        gstin: gstinClean,
        pan: gstinClean && gstinClean.length >= 12 ? gstinClean.slice(2, 12) : (body.pan || null),
        owner_name: ownerName || companyName,
        owner_email: ownerEmail,
        owner_phone: ownerPhone,
        address_line1: String(body.address_line1 ?? '').trim() || null,
        city: String(body.city ?? 'Mumbai').trim() || 'Mumbai',
        state: String(body.state ?? 'Maharashtra').trim() || 'Maharashtra',
        state_code: stateCode,
        pincode: String(body.pincode ?? '').trim() || null,
        license_status: licenseStatus,
        one_time_paid_amount_paise: oneTimePaidPaise,
        one_time_paid_at: oneTimePaidAt,
        plan_code: planCode,
        billing_cycle: billingCycle,
        subscription_expires_at: subscriptionExpiresAt,
        grace_until: graceUntil,
        max_users: maxUsers,
        track_stock: body.track_stock !== undefined ? Boolean(body.track_stock) : true,
        current_financial_year: getCurrentIndianFY(),
      };

      const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc('provision_store_defaults_atomic', {
        p_payload: rpcPayload,
      });

      if (rpcErr || !rpcRes?.store) {
        await rollbackCreatedAuthUser();
        return jsonResponse(
          { error: `Atomic store provisioning failed: ${rpcErr?.message || 'Unknown database error'}` },
          400
        );
      }

      return jsonResponse(
        {
          success: true,
          store: rpcRes.store,
          store_id: rpcRes.store_id,
          owner_user_id: ownerUserId,
          attached_existing_user: attachedExistingUser,
        },
        200
      );
    } catch (innerErr) {
      await rollbackCreatedAuthUser();
      throw innerErr;
    }
  } catch (err) {
    return jsonResponse({ error: (err as Error)?.message || 'Internal provisioning error' }, 500);
  }
});
