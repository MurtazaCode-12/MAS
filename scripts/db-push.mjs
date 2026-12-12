import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pkg from 'pg';
const { Client } = pkg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// Read environment variables from .env.production or .env.local if present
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

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('[!] DATABASE_URL environment variable is required (set in .env.local).');
  process.exit(1);
}

async function runMigrations() {
  console.log('================================================================');
  console.log('MAS (Mcodes Accounting Software) - Supabase Production Migration');
  console.log('================================================================');
  console.log(`Target Database: ${DATABASE_URL.replace(/:[^:]*@/, ':****@')}`);

  const client = new Client({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });

  try {
    await client.connect();
    console.log('[✓] Connected to Supabase PostgreSQL database successfully.\n');

    // Create migrations tracker table
    await client.query(`
      CREATE TABLE IF NOT EXISTS _mas_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const { rows: appliedRows } = await client.query('SELECT name FROM _mas_migrations;');
    const appliedSet = new Set(appliedRows.map((r) => r.name));

    const migrationsDir = path.join(rootDir, 'supabase', 'migrations');
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    console.log(`Found ${files.length} migration files in supabase/migrations/:\n`);

    for (const file of files) {
      if (appliedSet.has(file)) {
        console.log(`  [SKIP] ${file} (already applied)`);
        continue;
      }

      console.log(`  [RUN]  Applying ${file}...`);
      const sqlContent = fs.readFileSync(path.join(migrationsDir, file), 'utf8');

      try {
        await client.query('BEGIN;');
        await client.query(sqlContent);
        await client.query('INSERT INTO _mas_migrations (name) VALUES ($1);', [file]);
        await client.query('COMMIT;');
        console.log(`  [✓]    SUCCESS: ${file}\n`);
      } catch (migrationError) {
        await client.query('ROLLBACK;');
        console.error(`  [✗]    FAILED: ${file}`);
        console.error(`         Error: ${migrationError.message}\n`);
        throw migrationError;
      }
    }

    // Check if seed should be run
    const { rows: storeRows } = await client.query('SELECT COUNT(*) as cnt FROM stores;');
    const storeCount = parseInt(storeRows[0].cnt, 10);

    const seedFile = path.join(rootDir, 'supabase', 'seed.sql');
    if (storeCount === 0 && fs.existsSync(seedFile)) {
      console.log('  [SEED] Database tables are empty. Applying initial seed data...');
      const seedSql = fs.readFileSync(seedFile, 'utf8');
      try {
        await client.query('BEGIN;');
        await client.query(seedSql);
        await client.query('COMMIT;');
        console.log('  [✓]    SUCCESS: seed.sql applied!\n');
      } catch (seedErr) {
        await client.query('ROLLBACK;');
        console.warn(`  [!]    Seed notice: ${seedErr.message}\n`);
      }
    }

    console.log('================================================================');
    console.log('[✓] ALL MIGRATIONS APPLIED SUCCESSFULLY TO SUPABASE PRODUCTION!');
    console.log('================================================================');
  } catch (err) {
    console.error('\n[FATAL ERROR during database migration]:', err.message);
    process.exit(1);
  } finally {
    await client.end();
  }
}

runMigrations();
