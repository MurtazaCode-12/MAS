/**
 * MAS — Supabase Keep-Alive & Health Ping Runner
 * 
 * Executes the health_check_ping() RPC against the live Supabase instance.
 * Keeps the Supabase free-tier project from pausing after 7 days of inactivity.
 * 
 * Usage:
 *   node scripts/supabase_keep_alive.js
 * 
 * Or scheduled via cron / GitHub Actions.
 */

const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const path = require('path');

function getCredentials() {
  let url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  let key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;

  if (!url || !key) {
    const envPaths = ['.env.production', '.env.local', '.env'];
    for (const ep of envPaths) {
      const fullPath = path.resolve(__dirname, '..', ep);
      if (fs.existsSync(fullPath)) {
        const lines = fs.readFileSync(fullPath, 'utf8').split('\n');
        for (const line of lines) {
          if (!url && line.startsWith('NEXT_PUBLIC_SUPABASE_URL=')) {
            url = line.split('=')[1].trim();
          }
          if (!key && line.startsWith('NEXT_PUBLIC_SUPABASE_ANON_KEY=')) {
            key = line.split('=')[1].trim();
          }
        }
      }
    }
  }

  return { url, key };
}

async function ping() {
  const { url, key } = getCredentials();
  if (!url || !key) {
    console.error('[-] Supabase URL or Anon Key not found.');
    process.exit(1);
  }

  const startTime = Date.now();
  console.log(`[+] Pinging Supabase at ${url}...`);

  const supabase = createClient(url, key);
  try {
    const { data, error } = await supabase.rpc('health_check_ping');
    const latency = Date.now() - startTime;

    if (error) {
      console.error(`[-] Health ping failed (${latency}ms):`, error.message);
      process.exit(1);
    }

    console.log(`[✓] Supabase is ONLINE & HEALTHY (${latency}ms)`);
    console.log(`    Timestamp: ${data.server_timestamp}`);
    console.log(`    Stores: ${data.stores_count} | Parties: ${data.parties_count} | Invoices: ${data.invoices_count} | Products: ${data.products_count}`);
    process.exit(0);
  } catch (err) {
    console.error('[-] Unexpected ping error:', err);
    process.exit(1);
  }
}

ping();
