import fs from 'fs';
import { createClient } from '@supabase/supabase-js';

const envFile = fs.readFileSync('.env.local', 'utf8');
const env = {};
envFile.split('\n').forEach(line => {
  const trimmed = line.trim();
  if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
    const idx = trimmed.indexOf('=');
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    env[key] = val;
  }
});

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
const storeId = 'a0000000-0000-0000-0000-000000000001';
const vikasPartyId = 'f0000000-0000-0000-0000-000000000001';
const cashPartyId = 'f0000000-0000-0000-0000-000000000003';

async function verify() {
  console.log('====================================================');
  console.log('MAS END-TO-END VERIFICATION: BILLING -> LEDGER -> REGISTER');
  console.log('====================================================');

  const testTaxNumber = 'INV-TEST-' + Math.floor(1000 + Math.random() * 9000);
  const testMemoNumber = 'EST-TEST-' + Math.floor(1000 + Math.random() * 9000);

  // 1. Create Tax Invoice for Vikas
  console.log(`\n1. Creating Tax Invoice ${testTaxNumber} for Vikas Electronics...`);
  const taxPayload = {
    store_id: storeId,
    party_id: vikasPartyId,
    party_name: 'Vikas Electronics & Hardware',
    party_phone: '9820112233',
    invoice_type: 'PAKKA_GST',
    invoice_number: testTaxNumber,
    invoice_date: '2026-11-28',
    payment_mode: 'CREDIT',
    paid_amount_paise: 0,
    items: [
      {
        product_id: '10000000-0000-0000-0000-000000000001',
        product_name: 'Havells 12W LED Bulb',
        uom_id: 'e0000000-0000-0000-0000-000000000001',
        quantity_billed: 5,
        unit_rate_paise: 10000,
        taxable_value_paise: 50000,
        gst_rate: 18,
        cgst_paise: 4500,
        sgst_paise: 4500,
        igst_paise: 0,
        total_item_paise: 59000
      }
    ]
  };

  const { data: taxRes, error: taxErr } = await supabase.rpc('create_invoice_atomic', { p_payload: taxPayload });
  if (taxErr) {
    console.error('FAILED to create Tax Invoice:', taxErr);
    process.exit(1);
  }
  console.log('[✓] Tax Invoice created:', taxRes);

  // 2. Create Estimate Memo for Cash Customer
  console.log(`\n2. Creating Estimate Memo ${testMemoNumber} for Cash Customer...`);
  const memoPayload = {
    store_id: storeId,
    party_id: cashPartyId,
    party_name: 'Counter Cash Customer',
    invoice_type: 'KACCHA_ESTIMATE',
    invoice_number: testMemoNumber,
    invoice_date: '2026-11-28',
    payment_mode: 'CASH',
    paid_amount_paise: 4400,
    items: [
      {
        product_id: '10000000-0000-0000-0000-000000000002',
        product_name: 'ADJUSTABLE BRACKET - 11',
        size_id: '20000000-0000-0000-0000-000000000002',
        quantity_billed: 1,
        unit_rate_paise: 4400,
        taxable_value_paise: 4400,
        gst_rate: 0,
        cgst_paise: 0,
        sgst_paise: 0,
        igst_paise: 0,
        total_item_paise: 4400
      }
    ]
  };

  const { data: memoRes, error: memoErr } = await supabase.rpc('create_invoice_atomic', { p_payload: memoPayload });
  if (memoErr) {
    console.error('FAILED to create Estimate Memo:', memoErr);
    process.exit(1);
  }
  console.log('[✓] Estimate Memo created:', memoRes);

  // 3. Verify Customer-Wise Ledger query (view_segregated_ledger)
  console.log('\n3. Querying Customer-Wise Ledger for Vikas...');
  const { data: vikasLedger, error: vlErr } = await supabase
    .from('view_segregated_ledger')
    .select('*')
    .eq('party_id', vikasPartyId)
    .order('created_at', { ascending: false });

  if (vlErr) {
    console.error('Customer-Wise Ledger query failed:', vlErr);
    process.exit(1);
  }
  console.log(`[✓] Vikas Ledger entries found: ${vikasLedger.length}`);
  const foundTax = vikasLedger.find(e => e.document_number === testTaxNumber);
  if (!foundTax) {
    console.error(`ERROR: Newly created Tax Invoice ${testTaxNumber} NOT in Vikas ledger!`);
    process.exit(1);
  }
  console.log('[✓] Verified newly created invoice in Customer Ledger:', {
    doc_no: foundTax.document_number,
    doc_type: foundTax.document_type,
    debit_paise: foundTax.debit_paise,
    scope: foundTax.ledger_scope
  });

  // 4. Verify Master Bill Register (/invoices) query
  console.log('\n4. Querying Master Bill Register (/invoices)...');
  const { data: regInvoices, error: regErr } = await supabase
    .from('invoices')
    .select(`
      *,
      party:parties(*),
      invoice_items(*),
      bill_payments(*)
    `)
    .order('created_at', { ascending: false })
    .limit(5);

  if (regErr) {
    console.error('Master Bill Register query failed:', regErr);
    process.exit(1);
  }
  console.log(`[✓] Master Bill Register returned ${regInvoices.length} invoices.`);
  const foundInReg = regInvoices.find(i => i.invoice_number === testTaxNumber);
  if (!foundInReg) {
    console.error(`ERROR: ${testTaxNumber} not found in Master Register!`);
    process.exit(1);
  }
  console.log('[✓] Verified invoice in Master Register with joined party:', {
    invoice_number: foundInReg.invoice_number,
    party_name: foundInReg.party?.name,
    party_area: foundInReg.party?.area_name,
    total_paise: foundInReg.total_paise,
    items_count: foundInReg.invoice_items?.length
  });

  console.log('\n====================================================');
  console.log('ALL VERIFICATION CHECKS PASSED PERFECTLY (100% GREEN)');
  console.log('====================================================');
}

verify().catch(console.error);
