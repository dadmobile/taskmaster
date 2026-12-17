// All app data lives in memory, so the screen never waits for the network.
//
// Every change becomes an op that is (1) applied here at once, (2) written to
// localStorage, (3) sent to the server, and only removed from localStorage once
// the server confirms it. Closing the tab or losing the network loses nothing.

const OP = 'tm.op.';
const REJECTED = 'tm.rejected.';
const CACHE = 'tm.cache';
const TABLES = ['folders', 'lists', 'tasks'];
const BATCH = 40; // server limit per request

export const data = { folders: new Map(), lists: new Map(), tasks: new Map() };

// state: 'loading' | 'saved' | 'saving' | 'error' | 'signed-out'
export const status = { state: 'loading', waiting: 0, rejected: 0 };

let onChange = () => {};
export const subscribe = (fn) => { onChange = fn; };

// ---- Op storage. Falls back to memory if the browser refuses to store more. ----

const memoryOps = new Map();
const opKeys = () =>
  [...Object.keys(localStorage).filter((k) => k.startsWith(OP)), ...memoryOps.keys()].sort();
const readOp = (key) => memoryOps.get(key) ?? JSON.parse(localStorage.getItem(key));

function removeOp(key) {
  memoryOps.delete(key);
  localStorage.removeItem(key);
}

let sequence = 0;
const tabId = crypto.randomUUID().slice(0, 8);

function storeOp(op) {
  // Keys sort by time, then by order within this tab.
  const key = `${OP}${op.at}.${String(sequence++).padStart(8, '0')}.${tabId}`;
  try {
    localStorage.setItem(key, JSON.stringify(op));
  } catch {
    memoryOps.set(key, op);
  }
}

// ---- Changing data ----

let version = 0; // bumps whenever an in-flight load would be out of date
let reloadAfterSave = false;

function apply(op) {
  const table = data[op.table];
  if (op.create) {
    if (!table.has(op.id)) {
      table.set(op.id, {
        id: op.id, notes: '', done_at: null, archived_at: null, deleted_at: null,
        created_at: op.at, ...op.fields,
      });
    }
    return true;
  }
  const row = table.get(op.id);
  if (row) Object.assign(row, op.fields);
  return Boolean(row);
}

function commit(op) {
  version++;
  storeOp(op);
  // Restoring something we don't have in memory: fetch it once the change is saved.
  if (!apply(op)) reloadAfterSave = true;
  changed();
  flush();
}

export function create(table, fields) {
  const id = crypto.randomUUID();
  commit({ table, id, at: Date.now(), create: true, fields });
  return id;
}

export function update(table, id, fields) {
  commit({ table, id, at: Date.now(), fields });
}

// ---- Talking to the server ----

class SignedOut extends Error {}

export async function api(path, body) {
  const response = await fetch(path, {
    redirect: 'manual', // an expired sign-in answers with a redirect to the login page
    ...(body && {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) {
    throw new SignedOut('Signed out');
  }
  if (!response.ok) {
    throw Object.assign(new Error(`Server answered ${response.status}`), { status: response.status });
  }
  return response.json();
}

let saving = false;
let saveAgain = false;
let retryTimer;
let retryDelay = 1000;

export async function flush() {
  if (saving) { saveAgain = true; return; }
  saving = true;
  clearTimeout(retryTimer);
  try {
    do {
      saveAgain = false;
      // Only one tab sends at a time, so ops always arrive in order.
      await navigator.locks.request('tm-save', sendAll);
    } while (saveAgain);
    retryDelay = 1000;
    setState('saved');
  } catch (error) {
    setState(error instanceof SignedOut ? 'signed-out' : 'error');
    retryTimer = setTimeout(flush, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30_000);
  } finally {
    saving = false;
  }
  if (reloadAfterSave && status.state === 'saved') {
    reloadAfterSave = false;
    load();
  }
}

async function sendAll() {
  let size = BATCH;
  for (let keys = opKeys(); keys.length; keys = opKeys()) {
    setState('saving');
    const batch = keys.slice(0, size);
    try {
      await api('/api/ops', { ops: batch.map(readOp) });
    } catch (error) {
      if (error.status !== 400) throw error;
      // The server will never accept something in this batch. Go one at a time to
      // find it, then set it aside so it can't block everything behind it.
      if (batch.length > 1) { size = 1; continue; }
      console.error('Change rejected by the server', readOp(batch[0]));
      try {
        localStorage.setItem(batch[0].replace(OP, REJECTED), JSON.stringify(readOp(batch[0])));
      } catch { /* storage is full; it is still in the console */ }
    }
    version++;
    batch.forEach(removeOp);
  }
}

let loading = false;
let lastLoad = 0;

export async function load() {
  if (loading) return;
  loading = true;
  try {
    let fresh, before;
    do {
      before = version;
      fresh = await api('/api/state');
    } while (before !== version); // something changed meanwhile, so ask again
    lastLoad = Date.now();
    replaceData(fresh);
    if (!opKeys().length) setState('saved');
    changed();
  } catch (error) {
    setState(error instanceof SignedOut ? 'signed-out' : 'error');
    if (opKeys().length) reloadAfterSave = true; // the save retry will load again
    else setTimeout(load, 5000);
  } finally {
    loading = false;
  }
}

function replaceData(source) {
  for (const table of TABLES) data[table] = new Map(source[table].map((row) => [row.id, row]));
  for (const key of opKeys()) apply(readOp(key)); // keep changes the server hasn't seen
}

function setState(state) {
  status.state = state;
  status.waiting = opKeys().length;
  status.rejected = Object.keys(localStorage).filter((k) => k.startsWith(REJECTED)).length;
  onChange('status');
}

let cacheTimer;
function changed() {
  onChange('data');
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => {
    try {
      const copy = Object.fromEntries(TABLES.map((t) => [t, [...data[t].values()]]));
      localStorage.setItem(CACHE, JSON.stringify(copy));
    } catch { /* the cache only makes startup faster */ }
  }, 500);
}

export function start() {
  // Show the last known data straight away, then refresh it.
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE));
    if (cached) { replaceData(cached); onChange('data'); }
  } catch { localStorage.removeItem(CACHE); }

  if (opKeys().length) flush();
  load();

  // Catch up when coming back to the tab (changes may have come from another device).
  const refresh = () => {
    if (document.visibilityState !== 'visible') return;
    if (opKeys().length) flush();
    if (Date.now() - lastLoad > 5000) load();
  };
  document.addEventListener('visibilitychange', refresh);
  addEventListener('focus', refresh);
  addEventListener('online', refresh);

  // Other tabs in this browser: apply their changes as they happen.
  addEventListener('storage', (event) => {
    if (!event.key?.startsWith(OP)) return;
    version++;
    if (event.newValue) {
      if (!apply(JSON.parse(event.newValue))) reloadAfterSave = true;
      onChange('data');
    }
  });
}
