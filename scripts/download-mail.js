const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
loadEnv(path.join(ROOT, '.env'));

const driver = (process.env.DOWNLOAD_DRIVER || 'imap').toLowerCase();
const script = driver === 'playwright'
  ? 'scripts/download-gmail.js'
  : 'scripts/download-imap.js';

if (!['imap', 'playwright'].includes(driver)) {
  console.error(`Unknown DOWNLOAD_DRIVER "${driver}". Use "imap" or "playwright".`);
  process.exit(1);
}

const child = spawn(process.execPath, [script], {
  cwd: ROOT,
  env: process.env,
  stdio: 'inherit'
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }

  process.exit(code || 0);
});

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) return;

  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, '');
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}
