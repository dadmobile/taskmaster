// Loads an export file into the database, replacing whatever is there.
//   npm run restore -- <export.json>             this computer (stop the app first)
//   npm run restore -- <export.json> --remote    the hosted database
// If the database already has data you must add --replace. The old data is saved to
// the backups folder first.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { backupDir, migrate, query, runSql, stamp } from './lib.mjs';

const { values: { remote, replace }, positionals: [file] } = parseArgs({
  allowPositionals: true,
  options: { remote: { type: 'boolean' }, replace: { type: 'boolean' } },
});
if (!file) {
  console.error('Usage: npm run restore -- <export.json> [--remote] [--replace]');
  process.exit(1);
}

const COLUMNS = {
  folders: ['id', 'name', 'position', 'deleted_at', 'created_at', 'updated_at'],
  lists: ['id', 'folder_id', 'name', 'position', 'archived_at', 'deleted_at', 'created_at', 'updated_at'],
  tasks: ['id', 'list_id', 'title', 'notes', 'position', 'done_at', 'deleted_at', 'created_at', 'updated_at'],
};
const TABLES = Object.keys(COLUMNS);
const readAll = () => Object.fromEntries(TABLES.map((t) => [t, query(`SELECT * FROM ${t} ORDER BY id`, remote)]));
const count = (d) => TABLES.map((t) => `${d[t].length} ${t}`).join(', ');

function literal(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  throw new Error(`Can't store ${JSON.stringify(value)}`);
}

const source = JSON.parse(readFileSync(file, 'utf8'));
if (source.format !== 'taskmaster-export' || source.version !== 1) throw new Error('Not a Taskmaster export file');

migrate(remote);
const existing = readAll();
if (TABLES.some((t) => existing[t].length)) {
  if (!replace) {
    console.error(`The database already has ${count(existing)}.\nAdd --replace to overwrite it (a safety copy is saved first).`);
    process.exit(1);
  }
  const safety = join(backupDir, `${stamp()}-before-restore.json`);
  writeFileSync(safety, JSON.stringify({ format: 'taskmaster-export', version: 1, ...existing }, null, 1), { mode: 0o600 });
  console.log(`Saved what was there (${count(existing)}) to ${safety}`);
}

runSql([
  ...TABLES.toReversed().map((t) => `DELETE FROM ${t};`),
  ...TABLES.flatMap((t) => source[t].map((row) =>
    `INSERT INTO ${t} (${COLUMNS[t].join(', ')}) VALUES (${COLUMNS[t].map((c) => literal(row[c])).join(', ')});`)),
].join('\n'), remote);

// Read everything back and compare, value by value.
const restored = readAll();
for (const t of TABLES) {
  const want = new Map(source[t].map((row) => [row.id, row]));
  if (want.size !== restored[t].length) throw new Error(`${t}: expected ${want.size} rows, found ${restored[t].length}`);
  for (const row of restored[t]) {
    for (const c of COLUMNS[t]) {
      if (row[c] !== (want.get(row.id)?.[c] ?? null)) throw new Error(`${t} ${row.id}: ${c} does not match`);
    }
  }
}
console.log(`Restored and checked: ${count(restored)}`);
