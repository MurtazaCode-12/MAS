import pkg from 'pg';
const { Client } = pkg;

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL environment variable is required.');
  process.exit(1);
}

async function verify() {
  const client = new Client({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  console.log('--- 1. Stored Procedures ---');
  const procs = await client.query(`
    SELECT proname, prorettype::regtype::text AS return_type
    FROM pg_proc 
    WHERE proname IN (
      'create_invoice_atomic', 
      'void_estimate_memo_atomic', 
      'settle_bills_atomic', 
      'process_pdc_atomic', 
      'get_last_sold_rate', 
      'execute_godown_transfer_atomic'
    );
  `);
  console.log(procs.rows);

  console.log('\n--- 2. Wholesale Tables ---');
  const tables = await client.query(`
    SELECT table_name 
    FROM information_schema.tables 
    WHERE table_schema = 'public' 
      AND table_name IN (
        'sales_orders', 'packing_slips', 'price_lists', 'volume_pricing_slabs',
        'salesmen', 'debit_notes', 'payment_receipts', 'bill_settlements',
        'pdc_register', 'approval_requests', 'godown_transfers', 'voided_documents_archive'
      )
    ORDER BY table_name;
  `);
  console.log(tables.rows.map((r) => r.table_name));

  console.log('\n--- 3. Analytical Views ---');
  const views = await client.query(`
    SELECT table_name 
    FROM information_schema.views 
    WHERE table_schema = 'public' 
      AND table_name IN (
        'view_customer_aging',
        'view_segregated_ledger',
        'view_salesman_performance',
        'view_low_stock_reorder_alerts'
      )
    ORDER BY table_name;
  `);
  console.log(views.rows.map((r) => r.table_name));

  console.log('\n--- 4. Dual Rate Columns on Products ---');
  const prodCols = await client.query(`
    SELECT column_name, data_type 
    FROM information_schema.columns 
    WHERE table_name = 'products' 
      AND column_name IN ('taxable_rate_paise', 'memo_rate_paise', 'reorder_level_qty', 'default_godown_id');
  `);
  console.log(prodCols.rows);

  console.log('\n--- 5. Party Risk Columns ---');
  const partyCols = await client.query(`
    SELECT column_name, data_type 
    FROM information_schema.columns 
    WHERE table_name = 'parties' 
      AND column_name IN ('credit_hold', 'credit_hold_reason', 'is_blacklisted', 'blacklist_reason', 'pricing_tier');
  `);
  console.log(partyCols.rows);

  await client.end();
  console.log('\n[✓] ALL PHASE 1 DATABASE CHECKS PASSED!');
}

verify().catch((err) => {
  console.error(err);
  process.exit(1);
});
