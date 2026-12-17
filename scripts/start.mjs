// Runs Taskmaster on this computer, and saves a backup whenever data has changed.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backupDir, dataDir, env, migrate, root, stamp, wranglerBin } from './lib.mjs';
import { offsite } from './offsite.mjs';

const port = process.env.PORT || '8787';
const url = `http://localhost:${port}`;

migrate(false);
const server = spawn(process.execPath, [
  wranglerBin, 'dev', '--port', port, '--persist-to', dataDir, '--var', 'LOCAL_DEV:1', '--show-interactive-dev-session=false',
  '--log-level', 'warn',
], { cwd: root, env, stdio: 'inherit' });
server.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));

const newest = readdirSync(backupDir).filter((f) => f.endsWith('.json')).sort().at(-1);
let last = newest && readFileSync(join(backupDir, newest), 'utf8');

async function backup() {
  try {
    const response = await fetch(`${url}/api/export`);
    if (!response.ok) throw new Error(`export answered ${response.status}`);
    const text = JSON.stringify(await response.json(), null, 1);
    if (text !== last) {
      writeFileSync(join(backupDir, `${stamp()}.json`), text, { mode: 0o600 });
      last = text;
    }
    await offsite(text);
  } catch (error) {
    console.error(`BACKUP FAILED: ${error.message}`);
  }
}

// wrangler can lose its web process and keep running without it. Quit if the app stops
// answering, so auto-start brings up a fresh one.
let misses = 0;
async function check() {
  const ok = await fetch(`${url}/api/archive`, { signal: AbortSignal.timeout(5_000) }).then((r) => r.ok, () => false);
  misses = ok ? 0 : misses + 1;
  if (misses < 3) return;
  console.error(`${stamp()} Taskmaster stopped answering. Quitting.`);
  server.kill();
  setTimeout(() => { server.kill('SIGKILL'); process.exit(1); }, 5_000);
}

console.log(`\n  Taskmaster:  ${url}\n  Data:        ${dataDir}\n  Backups:     ${backupDir} (every 15 minutes, when something changed)\n`);
setTimeout(backup, 15_000);
setInterval(backup, 15 * 60_000);
setInterval(check, 10_000);
