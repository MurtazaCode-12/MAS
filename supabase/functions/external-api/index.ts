// Supabase Edge Function: external-api
// Multi-App Gateway authenticated strictly via x-api-key SHA-256 hash lookup.
// Routes: GET /v1/health, GET /v1/products, GET /v1/parties, POST /v1/sales-orders

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.6';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'x-api-key, authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function normalizeExternalApiPath(pathname: string): string {
  let clean = (pathname || '/').replace(/\/+/g, '/');
  clean = clean.replace(/^\/functions\/v1\/external-api(?=\/|$)/, '');
  clean = clean.replace(/^\/external-api(?=\/|$)/, '');
  if (!clean.startsWith('/')) clean = '/' + clean;
  if (clean.length > 1 && clean.endsWith('/')) clean = clean.slice(0, -1);
  return clean;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  const bytes = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function getEffectiveLicenseStatus(store: {
  license_status?: string | null;
  subscription_expires_at?: string | null;
  grace_until?: string | null;
}): string {
  const base = String(store.license_status || 'ACTIVE').toUpperCase();
  if (base === 'REVOKED' || base === 'SUSPENDED' || base === 'RESTRICTED') {
    return base;
  }
  const now = Date.now();
  const expMs = store.subscription_expires_at ? Date.parse(store.subscription_expires_at) : NaN;
  const graceMs = store.grace_until ? Date.parse(store.grace_until) : NaN;
  if (!Number.isNaN(expMs) && now > expMs) {
    if (!Number.isNaN(graceMs) && now <= graceMs) {
      return 'GRACE_PERIOD';
    }
    return 'SUSPENDED';
  }
  return base;
}

function runBackground(task: Promise<unknown>): void {
  const edgeRt = (globalThis as any).EdgeRuntime;
  if (edgeRt && typeof edgeRt.waitUntil === 'function') {
    edgeRt.waitUntil(task.catch(() => {}));
  } else {
    task.catch(() => {});
  }
}

function toRupeeString(paise: number | null | undefined): string {
  const n = Math.trunc(Number(paise || 0));
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: 'Server configuration error' }, 500);
    }

    const rawApiKey = (req.headers.get('x-api-key') || '').trim();
    if (!rawApiKey) {
      return jsonResponse({ error: 'Missing x-api-key header' }, 401);
    }

    const keyHash = await sha256Hex(rawApiKey);
    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: keyRecord, error: keyErr } = await supabaseAdmin
      .from('store_api_keys')
      .select('id, store_id, key_prefix, scopes, is_active, revoked_at')
      .eq('key_hash', keyHash)
      .maybeSingle();

    if (keyErr || !keyRecord || !keyRecord.is_active || keyRecord.revoked_at) {
      return jsonResponse({ error: 'Invalid or revoked API key' }, 401);
    }

    const { data: storeRow, error: storeErr } = await supabaseAdmin
      .from('stores')
      .select('id, name, state_code, license_status, subscription_expires_at, grace_until, track_stock')
      .eq('id', keyRecord.store_id)
      .maybeSingle();

    if (storeErr || !storeRow) {
      return jsonResponse({ error: 'Associated organization not found' }, 401);
    }

    const effectiveLicenseStatus = getEffectiveLicenseStatus(storeRow);
    if (effectiveLicenseStatus === 'REVOKED' || effectiveLicenseStatus === 'SUSPENDED') {
      return jsonResponse(
        {
          error: `Organization license is ${effectiveLicenseStatus}. API access disabled.`,
          code: effectiveLicenseStatus === 'REVOKED' ? 'LICENSE_REVOKED' : 'LICENSE_SUSPENDED',
        },
        403
      );
    }

    const url = new URL(req.url);
    const route = normalizeExternalApiPath(url.pathname);
    const scopes: string[] = Array.isArray(keyRecord.scopes) ? keyRecord.scopes : [];
    const storeId: string = keyRecord.store_id;

    // Non-blocking last_used_at audit stamp
    runBackground(
      Promise.resolve(
        supabaseAdmin
          .from('store_api_keys')
          .update({ last_used_at: new Date().toISOString() })
          .eq('id', keyRecord.id)
      )
    );

    // -------------------------------------------------------------------------
    // GET /v1/health
    // -------------------------------------------------------------------------
    if (req.method === 'GET' && route === '/v1/health') {
      return jsonResponse({
        status: 'ok',
        store_id: storeId,
        key_prefix: keyRecord.key_prefix,
        scopes,
        license_status: effectiveLicenseStatus,
      });
    }

    // -------------------------------------------------------------------------
    // GET /v1/products (requires catalog:read)
    // -------------------------------------------------------------------------
    if (req.method === 'GET' && route === '/v1/products') {
      if (!scopes.includes('catalog:read')) {
        return jsonResponse(
          { error: 'API key lacks required scope: catalog:read', code: 'INSUFFICIENT_SCOPE' },
          403
        );
      }

      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const rawLimit = parseInt(url.searchParams.get('limit') || '100', 10) || 100;
      const limit = Math.min(200, Math.max(1, rawLimit));
      const from = (page - 1) * limit;
      const to = from + limit - 1;
      const updatedSince = (url.searchParams.get('updated_since') || '').trim();

      if (updatedSince && Number.isNaN(Date.parse(updatedSince))) {
        return jsonResponse({ error: 'Invalid updated_since ISO timestamp' }, 400);
      }

      let prodQuery = supabaseAdmin
        .from('products')
        .select(
          'id, store_id, item_code, sku, barcode, name, description, category_name, hsn_code, gst_rate, base_uom_id, current_stock_base_qty, taxable_rate_paise, memo_rate_paise, last_purchase_cost_paise, is_active, updated_at',
          { count: 'exact' }
        )
        .eq('store_id', storeId)
        .is('deleted_at', null)
        .or('is_active.is.null,is_active.eq.true');

      if (updatedSince) {
        prodQuery = prodQuery.gte('updated_at', updatedSince);
      }

      const { data: prodRows, count, error: prodErr } = await prodQuery
        .order('id', { ascending: true })
        .range(from, to);

      if (prodErr) {
        return jsonResponse({ error: prodErr.message || 'Failed to load products' }, 500);
      }

      const productList = Array.isArray(prodRows) ? prodRows : [];
      const productIds = productList.map((p: any) => p.id);

      const variantsByProduct = new Map<string, any[]>();
      if (productIds.length > 0) {
        const { data: varRows, error: varErr } = await supabaseAdmin
          .from('product_variants')
          .select(
            'id, product_id, variant_code, variant_type, size, sku, barcode, uom, hsn_code, gst_rate, taxable_rate_paise, memo_rate_paise, purchase_rate_paise, current_stock_base_qty, is_hidden, is_active, updated_at'
          )
          .eq('store_id', storeId)
          .in('product_id', productIds)
          .is('deleted_at', null)
          .or('is_hidden.is.null,is_hidden.eq.false')
          .or('is_active.is.null,is_active.eq.true');

        if (varErr) {
          return jsonResponse({ error: varErr.message || 'Failed to load canonical variants' }, 500);
        }

        for (const v of varRows || []) {
          const list = variantsByProduct.get(v.product_id) || [];
          list.push({
            id: v.id,
            variant_code: v.variant_code || v.sku,
            variant_type: v.variant_type,
            size: v.size,
            uom: v.uom || 'PCS',
            hsn_code: v.hsn_code,
            gst_rate: Number(v.gst_rate ?? 0),
            taxable_rate_paise: Number(v.taxable_rate_paise ?? 0),
            taxable_rate_rupees: toRupeeString(v.taxable_rate_paise),
            memo_rate_paise: Number(v.memo_rate_paise ?? 0),
            memo_rate_rupees: toRupeeString(v.memo_rate_paise),
            purchase_rate_paise: Number(v.purchase_rate_paise ?? 0),
            current_stock: Number(v.current_stock_base_qty ?? 0),
            updated_at: v.updated_at,
          });
          variantsByProduct.set(v.product_id, list);
        }
      }

      const data = productList.map((p: any) => ({
        id: p.id,
        item_code: p.item_code || p.sku,
        sku: p.sku,
        barcode: p.barcode,
        name: p.name,
        description: p.description,
        category_name: p.category_name,
        hsn_code: p.hsn_code,
        gst_rate: Number(p.gst_rate ?? 0),
        base_uom_id: p.base_uom_id,
        current_stock: Number(p.current_stock_base_qty ?? 0),
        taxable_rate_paise: Number(p.taxable_rate_paise ?? 0),
        taxable_rate_rupees: toRupeeString(p.taxable_rate_paise),
        memo_rate_paise: Number(p.memo_rate_paise ?? 0),
        memo_rate_rupees: toRupeeString(p.memo_rate_paise),
        purchase_rate_paise: Number(p.last_purchase_cost_paise ?? 0),
        updated_at: p.updated_at,
        variants: variantsByProduct.get(p.id) || [],
      }));

      return jsonResponse({
        data,
        pagination: {
          page,
          limit,
          total: count ?? data.length,
        },
      });
    }

    // -------------------------------------------------------------------------
    // GET /v1/parties (requires parties:read)
    // -------------------------------------------------------------------------
    if (req.method === 'GET' && route === '/v1/parties') {
      if (!scopes.includes('parties:read')) {
        return jsonResponse(
          { error: 'API key lacks required scope: parties:read', code: 'INSUFFICIENT_SCOPE' },
          403
        );
      }

      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const rawLimit = parseInt(url.searchParams.get('limit') || '100', 10) || 100;
      const limit = Math.min(200, Math.max(1, rawLimit));
      const from = (page - 1) * limit;
      const to = from + limit - 1;
      const search = (url.searchParams.get('search') || '').replace(/[,()%*]/g, '').trim();

      let partyQuery = supabaseAdmin
        .from('parties')
        .select(
          'id, store_id, code, ac_code, name, legal_name, trade_name, party_type, gstin, phone, whatsapp_no, email, office_address, billing_address, address_line1, address_line2, city, state, state_code, pincode, credit_limit_paise, credit_days, current_balance_paise, credit_hold, is_blacklisted, is_cash_counter, updated_at',
          { count: 'exact' }
        )
        .eq('store_id', storeId)
        .is('deleted_at', null)
        .or('is_active.is.null,is_active.eq.true');

      if (search) {
        partyQuery = partyQuery.or(`name.ilike.%${search}%,code.ilike.%${search}%,phone.ilike.%${search}%`);
      }

      const { data: partyRows, count, error: partyErr } = await partyQuery
        .order('name', { ascending: true })
        .range(from, to);

      if (partyErr) {
        return jsonResponse({ error: partyErr.message || 'Failed to load parties' }, 500);
      }

      const data = (partyRows || []).map((p: any) => ({
        ...p,
        credit_limit_paise: Number(p.credit_limit_paise ?? 0),
        credit_limit_rupees: toRupeeString(p.credit_limit_paise),
        current_balance_paise: Number(p.current_balance_paise ?? 0),
        current_balance_rupees: toRupeeString(p.current_balance_paise),
      }));

      return jsonResponse({
        data,
        pagination: {
          page,
          limit,
          total: count ?? data.length,
        },
      });
    }

    // -------------------------------------------------------------------------
    // POST /v1/sales-orders (requires orders:write & non-RESTRICTED license)
    // -------------------------------------------------------------------------
    if (req.method === 'POST' && route === '/v1/sales-orders') {
      if (effectiveLicenseStatus === 'RESTRICTED') {
        return jsonResponse(
          { error: 'Store license is RESTRICTED (read-only). Creating orders is disabled.', code: 'LICENSE_RESTRICTED' },
          403
        );
      }
      if (!scopes.includes('orders:write')) {
        return jsonResponse(
          { error: 'API key lacks required scope: orders:write', code: 'INSUFFICIENT_SCOPE' },
          403
        );
      }

      let body: any;
      try {
        body = await req.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON request body' }, 400);
      }

      const partyId = String(body?.party_id || '').trim();
      if (!UUID_REGEX.test(partyId)) {
        return jsonResponse({ error: 'Valid party_id UUID is required' }, 400);
      }

      const externalRef =
        typeof body?.external_ref === 'string' && body.external_ref.trim().length > 0
          ? body.external_ref.trim().slice(0, 120)
          : null;

      // Fast idempotency replay check before heavy validation/insert
      if (externalRef) {
        const { data: existingOrder } = await supabaseAdmin
          .from('sales_orders')
          .select('id, order_number, status, total_paise')
          .eq('store_id', storeId)
          .eq('external_ref', externalRef)
          .maybeSingle();

        if (existingOrder) {
          return jsonResponse(
            {
              idempotent_replay: true,
              order_id: existingOrder.id,
              order_number: existingOrder.order_number,
              status: existingOrder.status,
              total_paise: Number(existingOrder.total_paise ?? 0),
            },
            200
          );
        }
      }

      const rawItems = Array.isArray(body?.items) ? body.items : [];
      if (rawItems.length === 0) {
        return jsonResponse({ error: 'items array must contain at least 1 line item' }, 400);
      }

      const normalizedItems: Array<{
        product_id: string;
        variant_id: string | null;
        qty: number;
        rate_paise: number;
        discount_percent: number;
        gst_rate: number | null;
      }> = [];

      for (let i = 0; i < rawItems.length; i++) {
        const it = rawItems[i];
        const prodId = String(it?.product_id || '').trim();
        const varId = it?.variant_id ? String(it.variant_id).trim() : null;
        const qty = Number(it?.qty);
        const ratePaise = Math.round(Number(it?.rate_paise));
        const discPct = it?.discount_percent !== undefined ? Number(it.discount_percent) : 0;
        const gstOpt = it?.gst_rate !== undefined && it?.gst_rate !== null ? Number(it.gst_rate) : null;

        if (!UUID_REGEX.test(prodId)) {
          return jsonResponse({ error: `Item ${i + 1}: valid product_id UUID is required` }, 400);
        }
        if (varId && !UUID_REGEX.test(varId)) {
          return jsonResponse({ error: `Item ${i + 1}: invalid variant_id UUID` }, 400);
        }
        if (!Number.isFinite(qty) || qty <= 0) {
          return jsonResponse({ error: `Item ${i + 1}: qty must be > 0` }, 400);
        }
        if (!Number.isFinite(ratePaise) || ratePaise < 0) {
          return jsonResponse({ error: `Item ${i + 1}: rate_paise must be >= 0` }, 400);
        }
        if (!Number.isFinite(discPct) || discPct < 0 || discPct > 100) {
          return jsonResponse({ error: `Item ${i + 1}: discount_percent must be between 0 and 100` }, 400);
        }

        normalizedItems.push({
          product_id: prodId,
          variant_id: varId,
          qty,
          rate_paise: ratePaise,
          discount_percent: discPct,
          gst_rate: gstOpt,
        });
      }

      // Cross-Tenant ID Guard: verify party, products, and canonical variants all belong to storeId
      const { data: partyRow, error: partyLookupErr } = await supabaseAdmin
        .from('parties')
        .select('id, store_id, name, state_code, office_address, billing_address')
        .eq('id', partyId)
        .eq('store_id', storeId)
        .is('deleted_at', null)
        .maybeSingle();

      if (partyLookupErr || !partyRow) {
        return jsonResponse({ error: 'party_id does not exist in the authenticated store' }, 400);
      }

      const uniqueProdIds = Array.from(new Set(normalizedItems.map((x) => x.product_id)));
      const { data: prodLookupRows, error: prodLookupErr } = await supabaseAdmin
        .from('products')
        .select('id, store_id, base_uom_id, gst_rate')
        .eq('store_id', storeId)
        .in('id', uniqueProdIds)
        .is('deleted_at', null);

      if (prodLookupErr || !prodLookupRows || prodLookupRows.length !== uniqueProdIds.length) {
        return jsonResponse({ error: 'One or more product_id values do not exist in this store' }, 400);
      }
      const prodMap = new Map<string, any>(prodLookupRows.map((p: any) => [p.id, p]));

      const uniqueVarIds = Array.from(
        new Set(normalizedItems.map((x) => x.variant_id).filter((v): v is string => Boolean(v)))
      );
      const varMap = new Map<string, any>();
      if (uniqueVarIds.length > 0) {
        const { data: varLookupRows, error: varLookupErr } = await supabaseAdmin
          .from('product_variants')
          .select('id, store_id, product_id, gst_rate')
          .eq('store_id', storeId)
          .in('id', uniqueVarIds)
          .is('deleted_at', null);

        if (varLookupErr || !varLookupRows || varLookupRows.length !== uniqueVarIds.length) {
          return jsonResponse({ error: 'One or more variant_id values do not exist in this store' }, 400);
        }
        for (const vr of varLookupRows) {
          varMap.set(vr.id, vr);
        }
      }

      for (let i = 0; i < normalizedItems.length; i++) {
        const it = normalizedItems[i];
        if (it.variant_id) {
          const vr = varMap.get(it.variant_id);
          if (!vr || vr.product_id !== it.product_id) {
            return jsonResponse(
              { error: `Item ${i + 1}: variant_id does not belong to specified product_id` },
              400
            );
          }
        }
      }

      // Compute exact integer paise totals cleanly
      const isInterState = Boolean(
        partyRow.state_code && storeRow.state_code && partyRow.state_code !== storeRow.state_code
      );
      let subtotalPaise = 0;
      let totalDiscountPaise = 0;
      let totalTaxablePaise = 0;
      let totalCgstPaise = 0;
      let totalSgstPaise = 0;
      let totalIgstPaise = 0;

      const orderItemsPayload = normalizedItems.map((it) => {
        const prod = prodMap.get(it.product_id);
        const vr = it.variant_id ? varMap.get(it.variant_id) : null;
        const gstRate = it.gst_rate ?? Number(vr?.gst_rate ?? prod?.gst_rate ?? 0);
        const grossPaise = Math.round(it.qty * it.rate_paise);
        const discPaise = Math.min(grossPaise, Math.round((grossPaise * it.discount_percent) / 100));
        const taxablePaise = grossPaise - discPaise;

        let cgstPaise = 0;
        let sgstPaise = 0;
        let igstPaise = 0;
        if (gstRate > 0 && taxablePaise > 0) {
          if (isInterState) {
            igstPaise = Math.round((taxablePaise * gstRate) / 100);
          } else {
            cgstPaise = Math.round((taxablePaise * gstRate) / 200);
            sgstPaise = cgstPaise;
          }
        }
        const totalItemPaise = taxablePaise + cgstPaise + sgstPaise + igstPaise;

        subtotalPaise += grossPaise;
        totalDiscountPaise += discPaise;
        totalTaxablePaise += taxablePaise;
        totalCgstPaise += cgstPaise;
        totalSgstPaise += sgstPaise;
        totalIgstPaise += igstPaise;

        return {
          product_id: it.product_id,
          variant_id: it.variant_id,
          uom_id: prod.base_uom_id,
          conversion_multiplier: 1,
          ordered_qty: it.qty,
          dispatched_qty: 0,
          remaining_qty: it.qty,
          unit_rate_paise: it.rate_paise,
          discount_percent: it.discount_percent,
          discount_paise: discPaise,
          taxable_paise: taxablePaise,
          gst_rate: gstRate,
          cgst_paise: cgstPaise,
          sgst_paise: sgstPaise,
          igst_paise: igstPaise,
          total_item_paise: totalItemPaise,
        };
      });

      const grossPayablePaise = totalTaxablePaise + totalCgstPaise + totalSgstPaise + totalIgstPaise;
      const roundedRupees = Math.round(grossPayablePaise / 100);
      const totalPaise = roundedRupees * 100;
      const roundOffPaise = totalPaise - grossPayablePaise;

      const todayStr = new Date().toISOString().split('T')[0];
      const orderDate =
        typeof body?.order_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.order_date)
          ? body.order_date
          : todayStr;
      const expectedDate =
        typeof body?.expected_delivery_date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(body.expected_delivery_date)
          ? body.expected_delivery_date
          : null;

      const suffix = `${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 89)}`;
      const orderNumber = `ORD-API-${suffix}`;

      const { data: insertedOrder, error: orderErr } = await supabaseAdmin
        .from('sales_orders')
        .insert({
          store_id: storeId,
          order_number: orderNumber,
          order_date: orderDate,
          expected_delivery_date: expectedDate,
          party_id: partyId,
          status: 'CONFIRMED',
          external_ref: externalRef,
          subtotal_paise: subtotalPaise,
          discount_paise: totalDiscountPaise,
          taxable_paise: totalTaxablePaise,
          cgst_paise: totalCgstPaise,
          sgst_paise: totalSgstPaise,
          igst_paise: totalIgstPaise,
          round_off_paise: roundOffPaise,
          total_paise: totalPaise,
          transporter_name: typeof body?.transporter_name === 'string' ? body.transporter_name.trim() || null : null,
          dispatch_mode: typeof body?.dispatch_mode === 'string' ? body.dispatch_mode.trim() || 'ROAD' : 'ROAD',
          shipping_address:
            typeof body?.shipping_address === 'string'
              ? body.shipping_address.trim() || null
              : partyRow.billing_address || partyRow.office_address || null,
          notes: typeof body?.notes === 'string' ? body.notes.trim() || null : null,
        })
        .select('id, order_number, status, total_paise')
        .single();

      // Race-safe idempotency check on unique constraint 23505
      if (orderErr) {
        if (orderErr.code === '23505' && externalRef) {
          const { data: replayRow } = await supabaseAdmin
            .from('sales_orders')
            .select('id, order_number, status, total_paise')
            .eq('store_id', storeId)
            .eq('external_ref', externalRef)
            .maybeSingle();

          if (replayRow) {
            return jsonResponse(
              {
                idempotent_replay: true,
                order_id: replayRow.id,
                order_number: replayRow.order_number,
                status: replayRow.status,
                total_paise: Number(replayRow.total_paise ?? 0),
              },
              200
            );
          }
        }
        return jsonResponse({ error: orderErr.message || 'Failed to create sales order' }, 500);
      }

      const itemRowsToInsert = orderItemsPayload.map((it) => ({
        ...it,
        sales_order_id: insertedOrder.id,
      }));

      const { error: itemsErr } = await supabaseAdmin
        .from('sales_order_items')
        .insert(itemRowsToInsert);

      if (itemsErr) {
        await supabaseAdmin.from('sales_orders').delete().eq('id', insertedOrder.id).eq('store_id', storeId);
        return jsonResponse({ error: itemsErr.message || 'Failed to insert sales order line items' }, 500);
      }

      // Async signed webhook dispatch (non-blocking)
      runBackground(
        fetch(`${supabaseUrl}/functions/v1/dispatch-webhooks`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${serviceRoleKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            store_id: storeId,
            event_type: 'order.created',
            payload: {
              order_id: insertedOrder.id,
              order_number: insertedOrder.order_number,
              external_ref: externalRef,
              party_id: partyId,
              party_name: partyRow.name,
              status: insertedOrder.status,
              total_paise: totalPaise,
              total_rupees: toRupeeString(totalPaise),
              items_count: itemRowsToInsert.length,
            },
          }),
        })
      );

      return jsonResponse(
        {
          ok: true,
          idempotent_replay: false,
          order_id: insertedOrder.id,
          order_number: insertedOrder.order_number,
          external_ref: externalRef,
          status: insertedOrder.status,
          total_paise: totalPaise,
          total_rupees: toRupeeString(totalPaise),
        },
        201
      );
    }

    return jsonResponse({ error: `Route not found: ${req.method} ${route}` }, 404);
  } catch (err: any) {
    return jsonResponse({ error: err?.message || 'Unexpected external-api error' }, 500);
  }
});
