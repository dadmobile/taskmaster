// The whole backend: reads return plain rows, and every write is a small "op".
//
// An op is { table, id, at, create?, fields }. Ops are safe to send twice: a
// repeated create is ignored and a repeated update sets the same values. That is
// what lets the browser retry until it knows a change was saved.

const text = (max) => (v) => typeof v === 'string' && v.length <= max;
const name = (v) => text(5000)(v) && v.trim() !== '';
const number = (v) => Number.isFinite(v);
const time = (v) => v === null || (Number.isSafeInteger(v) && v > 0);
const id = (v) => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);

const TABLES = {
  folders: {
    fields: { name, position: number, deleted_at: time },
    required: ['name', 'position'],
  },
  lists: {
    fields: { folder_id: id, name, position: number, archived_at: time, deleted_at: time },
    required: ['folder_id', 'name', 'position'],
  },
  tasks: {
    fields: {
      list_id: id, title: name, notes: text(100_000), position: number,
      done_at: time, deleted_at: time,
    },
    required: ['list_id', 'title', 'position'],
  },
};

// D1's free plan allows 50 queries per request, and each op is one query.
const MAX_OPS = 40;

class BadRequest extends Error {}

function opToStatement(db, op) {
  const table = Object.hasOwn(TABLES, op?.table) && TABLES[op.table];
  if (!table) throw new BadRequest('unknown table');
  if (!id(op.id)) throw new BadRequest('bad id');
  if (op.at == null || !time(op.at)) throw new BadRequest('bad time');

  const fields = Object.entries(op.fields ?? {});
  if (!fields.length) throw new BadRequest('no fields');
  for (const [key, value] of fields) {
    const valid = Object.hasOwn(table.fields, key) && table.fields[key];
    if (!valid || !valid(value)) throw new BadRequest(`bad ${op.table}.${key}`);
  }
  // Table and column names below come from TABLES, never from the request.
  const columns = fields.map(([key]) => key);
  const values = fields.map(([, value]) => value);

  if (op.create) {
    for (const key of table.required) {
      if (!columns.includes(key)) throw new BadRequest(`missing ${op.table}.${key}`);
    }
    const all = ['id', ...columns, 'created_at', 'updated_at'];
    return db
      .prepare(`INSERT INTO ${op.table} (${all.join(', ')}) VALUES (${all.map(() => '?').join(', ')})
                ON CONFLICT(id) DO NOTHING`)
      .bind(op.id, ...values, op.at, op.at);
  }
  return db
    .prepare(`UPDATE ${op.table} SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .bind(...values, op.at, op.id);
}

// Requiring JSON means another website can't make the browser send this for it.
function requireJson(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    throw new BadRequest('expected JSON');
  }
}

// TEMPORARY: see log() in public/drag.js.
async function debug(request) {
  requireJson(request);
  console.warn(`DRAG ${new Date().toISOString()} ${(await request.text()).replace(/[^ -~]/g, '?').slice(0, 600)}`);
  return { ok: true };
}

async function saveOps(db, request) {
  requireJson(request);
  let ops;
  try {
    ({ ops } = await request.json());
  } catch {
    throw new BadRequest('invalid JSON');
  }
  if (!Array.isArray(ops) || !ops.length || ops.length > MAX_OPS) {
    throw new BadRequest(`expected 1-${MAX_OPS} ops`);
  }
  const statements = ops.map((op) => opToStatement(db, op));
  try {
    await db.batch(statements); // all or nothing
  } catch (error) {
    if (/FOREIGN KEY/i.test(error.message)) throw new BadRequest('unknown folder or list');
    throw error;
  }
  return { saved: ops.length };
}

async function rows(db, queries) {
  const names = Object.keys(queries);
  const results = await db.batch(names.map((n) => db.prepare(queries[n])));
  return Object.fromEntries(names.map((n, i) => [n, results[i].results]));
}

const LIVE_LISTS = `SELECT l.id FROM lists l JOIN folders f ON f.id = l.folder_id
  WHERE l.deleted_at IS NULL AND l.archived_at IS NULL AND f.deleted_at IS NULL`;

const getState = (db) => rows(db, {
  folders: 'SELECT * FROM folders WHERE deleted_at IS NULL',
  lists: `SELECT * FROM lists WHERE id IN (${LIVE_LISTS})`,
  tasks: `SELECT * FROM tasks WHERE deleted_at IS NULL AND list_id IN (${LIVE_LISTS})`,
});

const getArchive = (db) => rows(db, {
  lists: `SELECT l.*, f.name AS folder_name, f.deleted_at AS folder_deleted_at
    FROM lists l JOIN folders f ON f.id = l.folder_id
    WHERE l.archived_at IS NOT NULL AND l.deleted_at IS NULL ORDER BY l.archived_at DESC`,
});

const getTrash = (db) => rows(db, {
  folders: 'SELECT * FROM folders WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 200',
  lists: `SELECT l.*, f.name AS folder_name, f.deleted_at AS folder_deleted_at
    FROM lists l JOIN folders f ON f.id = l.folder_id
    WHERE l.deleted_at IS NOT NULL ORDER BY l.deleted_at DESC LIMIT 200`,
  tasks: `SELECT t.*, l.name AS list_name FROM tasks t JOIN lists l ON l.id = t.list_id
    WHERE t.deleted_at IS NOT NULL AND t.list_id IN (${LIVE_LISTS})
    ORDER BY t.deleted_at DESC LIMIT 500`,
});

const getExport = async (db) => ({
  format: 'taskmaster-export',
  version: 1,
  ...(await rows(db, {
    folders: 'SELECT * FROM folders ORDER BY id',
    lists: 'SELECT * FROM lists ORDER BY id',
    tasks: 'SELECT * FROM tasks ORDER BY id',
  })),
});

async function getListTasks(db, listId) {
  const { results } = await db
    .prepare('SELECT * FROM tasks WHERE list_id = ? AND deleted_at IS NULL')
    .bind(listId).all();
  return { tasks: results };
}

async function route(request, env) {
  const { pathname } = new URL(request.url);
  const key = `${request.method} ${pathname}`;
  if (key === 'GET /api/state') return getState(env.DB);
  if (key === 'POST /api/ops') return saveOps(env.DB, request);
  if (key === 'POST /api/debug') return debug(request);
  if (key === 'GET /api/archive') return getArchive(env.DB);
  if (key === 'GET /api/trash') return getTrash(env.DB);
  if (key === 'GET /api/export') return getExport(env.DB);
  const list = key.match(/^GET \/api\/lists\/([\w-]{1,64})\/tasks$/);
  if (list) return getListTasks(env.DB, list[1]);
  return null;
}

const json = (body, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export default {
  async fetch(request, env) {
    // Closed by default. Only `npm start` on your own machine sets LOCAL_DEV; until
    // sign-in checking is added here, a deployed copy refuses every request.
    if (env.LOCAL_DEV !== '1') return json({ error: 'not signed in' }, 403);
    try {
      const body = await route(request, env);
      return body ? json(body) : json({ error: 'not found' }, 404);
    } catch (error) {
      if (error instanceof BadRequest) return json({ error: error.message }, 400);
      console.error(error);
      return json({ error: 'server error' }, 500);
    }
  },
};
