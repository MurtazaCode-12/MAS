// Supabase Edge Function: dispatch-webhooks
// Signed HMAC-SHA256 webhook dispatcher with SSRF guard and webhook_deliveries audit log.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.6';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function validateSsrfSafeHttpsUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl?: string;
  reason?: string;
} {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, reason: 'Webhook URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Invalid webhook URL syntax.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Blocked by SSRF policy: webhook URL must strictly use https://.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Blocked by SSRF policy: embedded credentials not permitted.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.')
  ) {
    return { valid: false, reason: `Blocked by SSRF policy: host "${host}" is restricted.` };
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return { valid: false, reason: `Blocked by SSRF policy: private/metadata IP "${host}".` };
    }
  }

  if (host.includes(':') && (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd'))) {
    return { valid: false, reason: `Blocked by SSRF policy: private IPv6 host "${host}".` };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

async function computeHmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  const bytes = new Uint8Array(sigBuf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: corsHeaders });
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

    const body = await req.json();
    const storeId = String(body?.store_id || '').trim();
    const eventType = String(body?.event_type || '').trim();
    const webhookId = body?.webhook_id ? String(body.webhook_id).trim() : null;
    const payload = body?.payload ?? {};

    if (!UUID_REGEX.test(storeId)) {
      return jsonResponse({ error: 'Valid store_id UUID is required' }, 400);
    }
    if (!eventType) {
      return jsonResponse({ error: 'event_type is required' }, 400);
    }
    if (webhookId && !UUID_REGEX.test(webhookId)) {
      return jsonResponse({ error: 'Invalid webhook_id UUID' }, 400);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const isServiceCaller = constantTimeEqual(token, serviceRoleKey);
    if (!isServiceCaller) {
      const { data: callerRes, error: callerErr } = await supabaseAdmin.auth.getUser(token);
      if (callerErr || !callerRes?.user) {
        return jsonResponse({ error: 'Unauthorized caller JWT' }, 401);
      }

      const { data: mem, error: memErr } = await supabaseAdmin
        .from('user_stores')
        .select('id, role, is_active, member_status')
        .eq('store_id', storeId)
        .eq('user_id', callerRes.user.id)
        .maybeSingle();

      if (
        memErr ||
        !mem ||
        !mem.is_active ||
        (mem.member_status && mem.member_status !== 'ACTIVE') ||
        !['OWNER', 'COMPANY_ADMIN'].includes(mem.role)
      ) {
        return jsonResponse(
          { error: 'Forbidden: Only active Store Owner or Company Admin can dispatch webhooks.' },
          403
        );
      }
    }

    let hooksQuery = supabaseAdmin
      .from('store_webhooks')
      .select('id, store_id, url, signing_secret, events, is_active')
      .eq('store_id', storeId)
      .eq('is_active', true);

    if (webhookId) {
      hooksQuery = hooksQuery.eq('id', webhookId);
    } else {
      hooksQuery = hooksQuery.contains('events', [eventType]);
    }

    const { data: webhooks, error: hooksErr } = await hooksQuery;
    if (hooksErr) {
      return jsonResponse({ error: hooksErr.message || 'Failed to load webhooks' }, 500);
    }

    const results: Array<{
      webhook_id: string;
      status: number | null;
      ok: boolean;
      error?: string;
    }> = [];

    for (const wh of webhooks || []) {
      const ssrfCheck = validateSsrfSafeHttpsUrl(wh.url);
      const deliveryEnvelope = {
        event: eventType,
        store_id: storeId,
        delivered_at: new Date().toISOString(),
        data: payload,
      };
      const rawBody = JSON.stringify(deliveryEnvelope);

      if (!ssrfCheck.valid || !ssrfCheck.normalizedUrl) {
        const errMsg = ssrfCheck.reason || 'Blocked by SSRF policy';
        await supabaseAdmin.from('webhook_deliveries').insert({
          webhook_id: wh.id,
          store_id: storeId,
          event_type: eventType,
          payload: deliveryEnvelope,
          response_status: null,
          response_body: null,
          error_message: errMsg,
        });
        results.push({ webhook_id: wh.id, status: null, ok: false, error: errMsg });
        continue;
      }

      const ts = Math.floor(Date.now() / 1000).toString();
      const signatureHex = await computeHmacHex(wh.signing_secret, `${ts}.${rawBody}`);

      let responseStatus: number | null = null;
      let responseBody: string | null = null;
      let errorMessage: string | null = null;

      try {
        const resp = await fetch(ssrfCheck.normalizedUrl, {
          method: 'POST',
          signal: AbortSignal.timeout(10_000),
          headers: {
            'Content-Type': 'application/json',
            'X-MAS-Event': eventType,
            'X-MAS-Timestamp': ts,
            'X-MAS-Signature': `t=${ts},v1=${signatureHex}`,
          },
          body: rawBody,
        });
        responseStatus = resp.status;
        const text = await resp.text();
        responseBody = text ? text.slice(0, 2000) : '';
        if (!resp.ok) {
          errorMessage = `HTTP ${resp.status}`;
        }
      } catch (fetchErr: any) {
        errorMessage = fetchErr?.message || 'Webhook delivery timeout / network failure';
      }

      await supabaseAdmin.from('webhook_deliveries').insert({
        webhook_id: wh.id,
        store_id: storeId,
        event_type: eventType,
        payload: deliveryEnvelope,
        response_status: responseStatus,
        response_body: responseBody,
        error_message: errorMessage,
      });

      results.push({
        webhook_id: wh.id,
        status: responseStatus,
        ok: responseStatus !== null && responseStatus >= 200 && responseStatus < 300,
        ...(errorMessage ? { error: errorMessage } : {}),
      });
    }

    return jsonResponse({
      ok: true,
      dispatched_count: results.length,
      results,
    });
  } catch (err: any) {
    return jsonResponse({ error: err?.message || 'Unexpected dispatch-webhooks error' }, 500);
  }
});
