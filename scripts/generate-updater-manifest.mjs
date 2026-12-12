#!/usr/bin/env node
/**
 * Generates Tauri v2 static updater manifest (`latest.json`) from the built NSIS
 * installer `.exe` and its detached Ed25519 `.exe.sig` signature.
 *
 * Usage:
 *   node scripts/generate-updater-manifest.mjs \
 *     --base-url "https://github.com/MurtazaCode-12/mas-releases/releases/latest/download" \
 *     --notes "MAS v1.0.0 initial production release"
 */

import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = 'true';
      }
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const baseUrlRaw = args['base-url'] || process.env.TAURI_RELEASE_BASE_URL;
const notes = args.notes || 'MAS Desktop release update';

if (!baseUrlRaw) {
  console.error('Error: --base-url is required (e.g. https://github.com/<user>/mas-releases/releases/latest/download)');
  process.exit(1);
}

const baseUrl = baseUrlRaw.replace(/\/+$/, '');
const tauriConfPath = path.resolve(process.cwd(), 'src-tauri', 'tauri.conf.json');
if (!fs.existsSync(tauriConfPath)) {
  console.error(`Error: Cannot find ${tauriConfPath}`);
  process.exit(1);
}

const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
const version = String(tauriConf.version || '').trim();
if (!version) {
  console.error('Error: Missing version in src-tauri/tauri.conf.json');
  process.exit(1);
}

const nsisDir = path.resolve(process.cwd(), 'src-tauri', 'target', 'release', 'bundle', 'nsis');
if (!fs.existsSync(nsisDir)) {
  console.error(`Error: NSIS bundle directory not found: ${nsisDir}. Run "npm run tauri build" first.`);
  process.exit(1);
}

const entries = fs.readdirSync(nsisDir);
const sigFiles = entries.filter((name) => name.toLowerCase().endsWith('.exe.sig'));
if (sigFiles.length === 0) {
  console.error(`Error: No signed .exe.sig artifact found in ${nsisDir}. Ensure TAURI_SIGNING_PRIVATE_KEY and bundle.createUpdaterArtifacts=true are configured.`);
  process.exit(1);
}

// Prefer matching current version in filename when multiple artifacts are present
const sigFilename =
  sigFiles.find((name) => name.includes(version)) || sigFiles[0];
const exeFilename = sigFilename.replace(/\.sig$/i, '');
const exePath = path.join(nsisDir, exeFilename);
const sigPath = path.join(nsisDir, sigFilename);

if (!fs.existsSync(exePath)) {
  console.error(`Error: Matching installer .exe missing for signature ${sigFilename}: ${exePath}`);
  process.exit(1);
}

const exeSize = fs.statSync(exePath).size;
const signature = fs.readFileSync(sigPath, 'utf8').trim();
if (!signature || exeSize <= 0) {
  console.error('Error: Signed installer .exe or .sig signature file is empty.');
  process.exit(1);
}

const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': {
      signature,
      url: `${baseUrl}/${encodeURIComponent(exeFilename)}`,
    },
  },
};

const outPath = args.out
  ? path.resolve(process.cwd(), args.out)
  : path.join(nsisDir, 'latest.json');

fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log(`Generated Tauri updater manifest: ${outPath}`);
console.log(`  Installer: ${exePath} (${exeSize} bytes)`);
console.log(`  Signature: ${sigPath}`);
console.log(`  Download URL: ${manifest.platforms['windows-x86_64'].url}`);
