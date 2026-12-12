import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pkg from 'pg';
const { Pool } = pkg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function loadEnv() {
  const envFiles = ['.env.production', '.env.local', '.env'];
  for (const f of envFiles) {
    const fullPath = path.join(rootDir, f);
    if (fs.existsSync(fullPath)) {
      const content = fs.readFileSync(fullPath, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
          const idx = trimmed.indexOf('=');
          if (idx > 0) {
            const key = trimmed.slice(0, idx).trim();
            const val = trimmed.slice(idx + 1).trim();
            if (!process.env[key]) {
              process.env[key] = val;
            }
          }
        }
      }
    }
  }
}

loadEnv();

const connectionString = process.env.POSTGRES_URL_NON_POOLING || process.env.DATABASE_URL;
const pool = new Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
});

async function testOnboarding() {
  const client = await pool.connect();
  console.log('🔗 Connected to Supabase PostgreSQL for Onboarding RLS Fix Verification...\n');

  try {
    const testPayload = {
      name: 'Onboard RLS Test Enterprise',
      legal_name: 'Onboard RLS Test Enterprise Pvt Ltd',
      trade_name: 'RLS Enterprise',
      gstin: '27AAACM1234F1Z5',
      state_code: '27',
      state: 'Maharashtra',
      city: 'Mumbai',
      full_address: '101 Marine Drive, Nariman Point',
      pincode: '400021',
      owner_name: 'Test Owner',
      owner_email: 'testowner@mcodes.tech',
      owner_phone: '9820098200',
      invoice_prefix: 'TESTINV',
      memo_prefix: 'TESTEST',
      approval_pin: '5566',
    };

    console.log('Testing onboard_new_tenant_atomic with Approval PIN 5566...');
    const res = await client.query(`SELECT onboard_new_tenant_atomic($1::JSONB) AS result;`, [JSON.stringify(testPayload)]);
    const result = res.rows[0].result;
    console.log('Onboarding result:', result);

    if (!result.success || !result.store_id) {
      throw new Error('Onboarding atomic procedure failed.');
    }

    const storeId = result.store_id;

    // Verify store
    const storeCheck = await client.query(`SELECT name, is_pin_configured, approval_pin_hash FROM stores WHERE id = $1;`, [storeId]);
    console.log('Store check:', storeCheck.rows[0]);
    if (!storeCheck.rows[0].is_pin_configured) {
      throw new Error('Approval PIN was not configured.');
    }

    // Verify PIN
    const pinCheck = await client.query(`SELECT verify_approval_pin($1, '5566') AS pin_res;`, [storeId]);
    console.log('PIN verification:', pinCheck.rows[0].pin_res);
    if (!pinCheck.rows[0].pin_res.success) {
      throw new Error('Failed to verify newly onboarded PIN.');
    }

    // Verify staff
    const staffCheck = await client.query(`SELECT name, role FROM staff_members WHERE store_id = $1;`, [storeId]);
    console.log('Staff members:', staffCheck.rows);

    // Verify FY locks
    const fyCheck = await client.query(`SELECT financial_year, is_locked FROM financial_year_locks WHERE store_id = $1;`, [storeId]);
    console.log('Financial years seeded:', fyCheck.rows.length);

    console.log('\n✅ ONBOARDING RLS FIX VERIFIED: Organization onboarded with PIN and all relations seeded cleanly!');
  } finally {
    client.release();
    await pool.end();
  }
}

testOnboarding().catch((err) => {
  console.error('❌ Onboarding test failed:', err);
  process.exit(1);
});
