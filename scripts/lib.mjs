import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export const root = join(import.meta.dirname, '..');
export const wranglerBin = join(root, 'node_modules/wrangler/bin/wrangler.js');
export const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' };

// Local data lives outside the repo: it is public, and checkouts get deleted.
export const dataDir = process.env.TASKMASTER_DATA || join(homedir(), '.taskmaster');
export const backupDir = join(dataDir, 'backups');
mkdirSync(backupDir, { recursive: true, mode: 0o700 });

export const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

export function wrangler(args) {
  const result = spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 30,
  });
  if (result.status !== 0) {
    throw new Error(`wrangler ${args.slice(0, 3).join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

const where = (remote) => (remote ? ['--remote'] : ['--local', '--persist-to', dataDir]);

export const migrate = (remote) =>
  wrangler(['d1', 'migrations', 'apply', 'taskmaster', ...where(remote)]);

export function query(sql, remote) {
  const out = wrangler(['d1', 'execute', 'taskmaster', ...where(remote), '--json', '--command', sql]);
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
}

export function runSql(sql, remote) {
  const dir = mkdtempSync(join(tmpdir(), 'taskmaster-'));
  try {
    const file = join(dir, 'restore.sql');
    writeFileSync(file, sql, { mode: 0o600 });
    wrangler(['d1', 'execute', 'taskmaster', ...where(remote), '--yes', '--file', file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
