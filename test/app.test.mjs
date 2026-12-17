// Runs the real app against a throwaway database, including a full restore.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const root = join(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'taskmaster-test-'));
const env = { ...process.env, TASKMASTER_DATA: dir, PORT: '8799' };
const url = 'http://localhost:8799';
let server;

async function startServer() {
  server = spawn(process.execPath, ['scripts/start.mjs'], { cwd: root, env, stdio: 'ignore' });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${url}/api/state`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not start');
}
async function stopServer() {
  const gone = new Promise((r) => server.once('exit', r));
  server.kill('SIGTERM');
  await gone;
}
const get = async (path) => (await fetch(url + path)).json();
const post = (body, headers = { 'content-type': 'application/json' }) =>
  fetch(`${url}/api/ops`, { method: 'POST', headers, body: JSON.stringify(body) });
const restore = (...args) =>
  spawnSync(process.execPath, ['scripts/restore.mjs', ...args], { cwd: root, env, encoding: 'utf8' });

const at = 1_700_000_000_000;
const nasty = `It's; "quoted" -- DROP TABLE tasks;\nline two 🎉 <b>x</b> \\n %s`;
const seed = [
  { table: 'folders', id: 'f1', at, create: true, fields: { name: 'Folder', position: 0 } },
  { table: 'lists', id: 'l1', at, create: true, fields: { folder_id: 'f1', name: 'List', position: 0 } },
  { table: 'tasks', id: 't1', at, create: true, fields: { list_id: 'l1', title: 'One', position: 0 } },
  { table: 'tasks', id: 't2', at, create: true, fields: { list_id: 'l1', title: nasty, notes: nasty, position: 0.123456789 } },
];

before(startServer);
after(async () => { await stopServer(); rmSync(dir, { recursive: true, force: true }); });

test('changes are saved, and sending them twice is harmless', async () => {
  assert.equal((await post({ ops: seed })).status, 200);
  assert.equal((await post({ ops: [{ table: 'tasks', id: 't1', at: at + 1, fields: { title: 'Renamed' } }] })).status, 200);
  assert.equal((await post({ ops: seed })).status, 200); // a late retry must not undo the rename
  const state = await get('/api/state');
  assert.equal(state.tasks.length, 2);
  assert.equal(state.tasks.find((t) => t.id === 't1').title, 'Renamed');
  assert.equal(state.tasks.find((t) => t.id === 't2').notes, nasty);
});

test('bad changes are refused, and nothing from that batch is saved', async () => {
  const good = { table: 'tasks', id: 't3', at, create: true, fields: { list_id: 'l1', title: 'x', position: 1 } };
  const bad = [
    { table: 'users', id: 'a', at, fields: { name: 'x' } },
    { table: 'constructor', id: 'a', at, fields: { name: 'x' } },
    { table: 'tasks', id: 't1', at, fields: { 'title = 1; --': 'x' } },
    { table: 'tasks', id: 't1', at, fields: { title: '' } },
    { table: 'tasks', id: 't1', at, fields: { position: 'x' } },
    { table: 'tasks', id: 't1', at, fields: {} },
    { table: 'tasks', id: 't4', at, create: true, fields: { title: 'no list', position: 0 } },
    { table: 'tasks', id: 't4', at, create: true, fields: { list_id: 'nope', title: 'x', position: 0 } },
    null,
  ];
  for (const op of bad) assert.equal((await post({ ops: [good, op] })).status, 400, JSON.stringify(op));
  assert.equal((await post({ ops: Array(41).fill(good) })).status, 400);
  assert.equal((await post({ ops: [good] }, { 'content-type': 'text/plain' })).status, 400);
  assert.equal((await get('/api/state')).tasks.length, 2);
});

test('archived and deleted things leave the main view but are never lost', async () => {
  const patch = (table, id, fields) => post({ ops: [{ table, id, at: at + 2, fields }] });
  await patch('lists', 'l1', { archived_at: at });
  assert.equal((await get('/api/state')).lists.length, 0);
  assert.equal((await get('/api/state')).tasks.length, 0);
  assert.equal((await get('/api/archive')).lists.length, 1);
  assert.equal((await get('/api/lists/l1/tasks')).tasks.length, 2);
  await patch('lists', 'l1', { archived_at: null });
  await patch('tasks', 't1', { deleted_at: at });
  assert.equal((await get('/api/state')).tasks.length, 1);
  assert.equal((await get('/api/trash')).tasks.length, 1);
  assert.equal((await get('/api/export')).tasks.length, 2);
});

test('an export restores exactly', async () => {
  const original = await get('/api/export');
  const file = join(dir, 'export.json');
  writeFileSync(file, JSON.stringify(original));
  await post({ ops: [{ table: 'tasks', id: 't2', at: at + 3, fields: { title: 'damaged' } }] });
  await stopServer();

  const refused = restore(file);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /already has/);
  const restored = restore(file, '--replace');
  assert.equal(restored.status, 0, restored.stderr);
  assert.ok(readdirSync(join(dir, 'backups')).some((f) => f.includes('before-restore')));

  await startServer();
  assert.deepEqual(await get('/api/export'), original);
});
