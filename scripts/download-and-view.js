const { spawn } = require('node:child_process');

const children = [];
const mode = process.argv[2] || 'all';
const downloadEnv = {
  ...process.env,
  MAX_EMAILS: mode === 'test' ? '10' : (process.env.MAX_EMAILS || '999999999')
};

const viewer = run('viewer', process.execPath, ['server/dev-server.js']);

setTimeout(() => {
  run('download', process.execPath, ['scripts/download-mail.js'], downloadEnv);
}, 1200);

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function run(label, command, args, env = process.env) {
  const child = spawn(command, args, {
    cwd: process.cwd(),
    env,
    stdio: ['inherit', 'pipe', 'pipe']
  });

  children.push(child);

  child.stdout.on('data', (chunk) => write(label, chunk));
  child.stderr.on('data', (chunk) => write(label, chunk));

  child.on('exit', (code, signal) => {
    if (label === 'download') {
      console.log(`\nDownload finished${signal ? ` by ${signal}` : ''}${code ? ` with code ${code}` : ''}.`);
      console.log('Viewer is still running. Press Ctrl+C to stop it.');
    }
  });

  return child;
}

function write(label, chunk) {
  for (const line of String(chunk).split(/\r?\n/)) {
    if (line.trim()) console.log(`[${label}] ${line}`);
  }
}

function shutdown() {
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  process.exit(0);
}
