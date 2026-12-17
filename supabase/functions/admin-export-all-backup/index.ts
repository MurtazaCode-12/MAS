// Supabase Edge Function: admin-export-all-backup
// Strict Super Admin Only (murtaza@mcodes.tech + app_metadata.is_super_admin === true):
// Paginates all live platform tables with 1000-row .range() loops, strips secret hashes/keys,
// logs PLATFORM_BACKUP_EXPORTED to audit_logs, and returns downloadable JSON backup.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.6';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'Content-Disposition, X-MAS-Backup-Exported-At',
};

const STRICT_SUPER_ADMIN_EMAIL = 'murtaza@mcodes.tech';
const PAGE_SIZE = 1000;

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

async function fetchAllPaginated(
  supabaseAdmin: ReturnType<typeof createClient>,
  table: string,
  selectColumns: string,
  opts?: { optional?: boolean; orderColumn?: string }
): Promise<any[]> {
  const allRows: any[] = [];
  let offset = 0;
  const orderCol = opts?.orderColumn ?? 'id';

  while (true) {
    let query = supabaseAdmin.from(table).select(selectColumns);
    if (orderCol) {
      query = query.order(orderCol, { ascending: true });
    }
    const { data, error } = await query.range(offset, offset + PAGE_SIZE - 1);

    if (error) {
      if (opts?.optional) {
        return [];
      }
      throw new Error(`Export failed querying ${table}: ${error.message}`);
    }

    if (!Array.isArray(data) || data.length === 0) {
      break;
    }

    allRows.push(...data);
    if (data.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  return allRows;
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonError('Method not allowed', 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonError('Server missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY', 500);
    }

    const authHeader = req.headers.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return jsonError('Missing Authorization bearer token', 401);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: callerRes, error: callerErr } = await supabaseAdmin.auth.getUser(token);
    if (callerErr || !callerRes?.user) {
      return jsonError('Unauthorized caller JWT', 401);
    }

    const caller = callerRes.user;
    if (
      caller.app_metadata?.is_super_admin !== true ||
      String(caller.email || '').trim().toLowerCase() !== STRICT_SUPER_ADMIN_EMAIL
    ) {
      return jsonError('Forbidden: Strict Super Admin privilege required.', 403);
    }

    const exportedAt = new Date().toISOString();
    const dateStamp = exportedAt.slice(0, 10);

    // Export all live core platform tables safely in batches of 1,000 rows
    // Explicitly omit credentials/secrets (approval_pin_hash, signing_secret, key_hash)
    const [
      stores,
      userStores,
      profiles,
      storeSettings,
      storeEntitlementOverrides,
      areas,
      routes,
      parties,
      partyOpeningBills,
      products,
      productVariants,
      productSizes,
      invoices,
      invoiceItems,
      billPayments,
      ledgerEntries,
      stockMovements,
      voucherSequences,
    ] = await Promise.all([
      fetchAllPaginated(supabaseAdmin, 'stores', '*'),
      fetchAllPaginated(supabaseAdmin, 'user_stores', '*'),
      fetchAllPaginated(
        supabaseAdmin,
        'profiles',
        'id, email, full_name, phone, username, auth_mode, is_super_admin, onboarding_completed, created_at, updated_at'
      ),
      fetchAllPaginated(
        supabaseAdmin,
        'store_settings',
        'store_id, track_stock, track_stock_configured, allow_negative_stock, onboarding_completed, is_pin_configured, current_financial_year, auto_round_off, show_mrp_on_bill, updated_at',
        { optional: true, orderColumn: 'store_id' }
      ),
      fetchAllPaginated(supabaseAdmin, 'store_entitlement_overrides', '*', { optional: true }),
      fetchAllPaginated(supabaseAdmin, 'areas', '*', { optional: true }),
      fetchAllPaginated(supabaseAdmin, 'routes', '*', { optional: true }),
      fetchAllPaginated(supabaseAdmin, 'parties', '*'),
      fetchAllPaginated(supabaseAdmin, 'party_opening_bills', '*', { optional: true }),
      fetchAllPaginated(supabaseAdmin, 'products', '*'),
      fetchAllPaginated(supabaseAdmin, 'product_variants', '*'),
      fetchAllPaginated(supabaseAdmin, 'product_sizes', '*', { optional: true }),
      fetchAllPaginated(supabaseAdmin, 'invoices', '*'),
      fetchAllPaginated(supabaseAdmin, 'invoice_items', '*'),
      fetchAllPaginated(supabaseAdmin, 'bill_payments', '*'),
      fetchAllPaginated(supabaseAdmin, 'ledger_entries', '*', { optional: true }),
      fetchAllPaginated(supabaseAdmin, 'stock_movements', '*', { optional: true }),
      fetchAllPaginated(supabaseAdmin, 'voucher_sequences', '*', { optional: true }),
    ]);

    const counts = {
      stores: stores.length,
      user_stores: userStores.length,
      profiles: profiles.length,
      store_settings: storeSettings.length,
      store_entitlement_overrides: storeEntitlementOverrides.length,
      areas: areas.length,
      routes: routes.length,
      parties: parties.length,
      party_opening_bills: partyOpeningBills.length,
      products: products.length,
      product_variants: productVariants.length,
      product_sizes: productSizes.length,
      invoices: invoices.length,
      invoice_items: invoiceItems.length,
      bill_payments: billPayments.length,
      ledger_entries: ledgerEntries.length,
      stock_movements: stockMovements.length,
      voucher_sequences: voucherSequences.length,
    };

    const { error: auditErr } = await supabaseAdmin.from('audit_logs').insert({
      store_id: null,
      user_id: caller.id,
      user_role: 'SUPER_ADMIN',
      entity_name: 'platform_backup',
      entity_id: `platform-backup-${dateStamp}`,
      table_name: 'platform_backup',
      record_id: `platform-backup-${dateStamp}`,
      action: 'PLATFORM_BACKUP_EXPORTED',
      new_state: {
        exported_at: exportedAt,
        actor_email: caller.email,
        counts,
      },
      after_data: {
        exported_at: exportedAt,
        actor_email: caller.email,
        counts,
      },
    });

    if (auditErr) {
      return jsonError(`Audit log insert failed: ${auditErr.message}`, 500);
    }

    const payload = {
      schema_version: 1,
      export_type: 'MAS_PLATFORM_FULL_BACKUP',
      exported_at: exportedAt,
      exported_by: caller.email,
      counts,
      tables: {
        stores,
        user_stores: userStores,
        profiles,
        store_settings: storeSettings,
        store_entitlement_overrides: storeEntitlementOverrides,
        areas,
        routes,
        parties,
        party_opening_bills: partyOpeningBills,
        products,
        product_variants: productVariants,
        product_sizes: productSizes,
        invoices,
        invoice_items: invoiceItems,
        bill_payments: billPayments,
        ledger_entries: ledgerEntries,
        stock_movements: stockMovements,
        voucher_sequences: voucherSequences,
      },
    };

    const filename = `mas-platform-backup-${dateStamp}.json`;

    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'X-MAS-Backup-Exported-At': exportedAt,
      },
    });
  } catch (err) {
    return jsonError((err as Error)?.message || 'Platform backup export failed.', 500);
  }
});
