import { data, status, subscribe, start, create, update, api } from './store.js';
import { initDrag, isDragging } from './drag.js';

const $ = (selector) => document.querySelector(selector);

// Make an element. Text always goes in as text, never as HTML.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'data') Object.assign(el.dataset, value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.filter((c) => c != null && c !== false));
  return el;
}

// ---- Reading the data ----

const byPosition = (a, b) => a.position - b.position || (a.id < b.id ? -1 : 1);
const live = (row) => !row.deleted_at && !row.archived_at;
const getFolders = () => [...data.folders.values()].filter(live).sort(byPosition);
const listsIn = (folderId) =>
  [...data.lists.values()].filter((l) => l.folder_id === folderId && live(l)).sort(byPosition);
const tasksIn = (listId) =>
  [...data.tasks.values()].filter((t) => t.list_id === listId && live(t));
const openTasks = (listId) => tasksIn(listId).filter((t) => !t.done_at).sort(byPosition);
const doneTasks = (listId) =>
  tasksIn(listId).filter((t) => t.done_at).sort((a, b) => b.done_at - a.done_at);

const topOf = (rows) => (rows.length ? rows[0].position - 1 : 0);
const bottomOf = (rows) => (rows.length ? rows.at(-1).position + 1 : 0);

// A position just before `beforeId` (or at the end). Positions are fractions, so
// moving one item normally changes only that item.
function positionBefore(table, siblings, beforeId) {
  const index = siblings.findIndex((s) => s.id === beforeId);
  if (index === -1) return bottomOf(siblings);
  if (index === 0) return topOf(siblings);
  const low = siblings[index - 1].position;
  const high = siblings[index].position;
  if (high - low > 1e-6) return (low + high) / 2;
  // Out of room after many moves to the same spot: renumber, leaving a gap.
  siblings.forEach((s, i) => update(table, s.id, { position: i < index ? i : i + 1 }));
  return index;
}

// ---- Small saved preferences ----

const collapsed = new Set(JSON.parse(localStorage.getItem('tm.collapsed') ?? '[]'));
function setCollapsed(id, value) {
  if (value) collapsed.add(id); else collapsed.delete(id);
  localStorage.setItem('tm.collapsed', JSON.stringify([...collapsed]));
}
let showDone = false;

// ---- What's on screen ----

let view = { name: 'list', id: null };
let editing = null; // { id, title, notes } while a task is open for editing
let stale = false; // something changed while we couldn't redraw

function readHash() {
  const [name, id] = location.hash.slice(1).split('/');
  if (name === 'archive' || name === 'trash') return { name, id };
  if (name === 'list') return { name, id };
  return { name: 'list', id: localStorage.getItem('tm.last-list') };
}

const currentList = () => {
  const list = view.name === 'list' && data.lists.get(view.id);
  return list && live(list) && data.folders.get(list.folder_id) ? list : null;
};
const openList = (id) => { location.hash = `list/${id}`; };

function render() {
  if (isDragging() || editing) { stale = true; return; }
  stale = false;
  renderSidebar();
  renderMain();
}

function renderSidebar() {
  $('#folders').replaceChildren(...getFolders().map((folder) => {
    const isCollapsed = collapsed.has(folder.id);
    const el = h('section', { className: `folder${isCollapsed ? ' collapsed' : ''}`, data: { id: folder.id } },
      h('div', { className: 'row folder-row', data: { drag: 'folder', id: folder.id } },
        h('span', {
          className: 'name', role: 'button', tabIndex: 0, ariaExpanded: String(!isCollapsed),
          onclick: () => toggleFolder(folder.id),
          onkeydown: (e) => { if (e.key === 'Enter') toggleFolder(folder.id); },
        }, folder.name),
        h('button', { className: 'icon', title: 'New list', ariaLabel: `New list in ${folder.name}`, onclick: () => newList(folder.id) }, '+'),
        h('button', { className: 'icon', ariaLabel: `Options for ${folder.name}`, onclick: (e) => folderMenu(e.currentTarget, folder) }, '⋯')),
      h('div', { className: 'lists' }, ...listsIn(folder.id).map(renderListRow)));
    return el;
  }));
  for (const link of document.querySelectorAll('#sidebar footer a')) {
    link.classList.toggle('current', link.hash === `#${view.name}`);
  }
}

function renderListRow(list) {
  const current = view.name === 'list' && view.id === list.id;
  return h('div', { className: `row list-row${current ? ' current' : ''}`, data: { drag: 'list', id: list.id } },
    h('a', { className: 'name', href: `#list/${list.id}` }, list.name),
    h('span', { className: 'count' }, String(openTasks(list.id).length || '')),
    h('button', { className: 'icon', ariaLabel: `Options for ${list.name}`, onclick: (e) => listMenu(e.currentTarget, list) }, '⋯'));
}

function toggleFolder(id) {
  setCollapsed(id, !collapsed.has(id));
  render();
}

function renderMain() {
  const list = currentList();
  $('#add').hidden = !list;
  $('#list-menu').hidden = !list;
  if (view.name === 'archive') return view.id ? renderArchivedList() : renderArchive();
  if (view.name === 'trash') return renderTrash();

  setTitle(list?.name ?? (status.state === 'loading' ? 'Loading…' : 'Pick a list'));
  if (!list) {
    const empty = !data.folders.size && status.state === 'saved';
    $('#content').replaceChildren(h('p', { className: 'empty' }, empty ? 'Make a folder to get started.' : ''));
    return;
  }
  const done = doneTasks(list.id);
  $('#content').replaceChildren(
    h('div', { id: 'open-tasks' }, ...openTasks(list.id).map(renderTask)),
    done.length && h('button', {
      id: 'show-done', className: 'quiet', ariaExpanded: String(showDone),
      onclick: () => { showDone = !showDone; render(); },
    }, `${showDone ? 'Hide' : 'Show'} done (${done.length})`) || '',
    showDone ? h('div', { id: 'done-tasks' }, ...done.map(renderTask)) : '');
}

function setTitle(text) {
  $('#title').textContent = text;
  document.title = text;
}

function renderTask(task) {
  const isDone = Boolean(task.done_at);
  const el = h('div', {
    className: `task${isDone ? ' done' : ''}`,
    data: { id: task.id, list: task.list_id, ...(!isDone && { drag: 'task' }) },
  },
    h('button', {
      className: 'circle', role: 'checkbox', ariaChecked: String(isDone),
      ariaLabel: `${isDone ? 'Mark not done' : 'Mark done'}: ${task.title}`,
      onclick: () => update('tasks', task.id, { done_at: isDone ? null : Date.now() }),
    }),
    h('div', {
      className: 'text', tabIndex: 0,
      onclick: (e) => { if (!e.target.closest('.link')) startEdit(task, el); },
      onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); startEdit(task, el); } },
    },
      h('div', { className: 'title' }, ...linkify(task.title)),
      task.notes && h('div', { className: 'notes' }, ...linkify(task.notes))));
  return el;
}

function linkify(text) {
  return text.split(/(https?:\/\/[^\s<>"]+)/).flatMap((part, i) => {
    if (i % 2 === 0) return part;
    const url = part.replace(/[.,;:!?)\]}'*]+$/, '');
    return [h('a', { className: 'link', href: url, target: '_blank', rel: 'noopener noreferrer' }, url), part.slice(url.length)];
  });
}

// ---- Editing a task ----

function startEdit(task, el) {
  endEdit();
  const keys = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); endEdit({ save: false }); }
    const isTitle = e.target === title;
    if (e.key === 'Enter' && !e.isComposing && (isTitle || e.metaKey || e.ctrlKey)) { e.preventDefault(); endEdit(); }
  };
  const title = h('textarea', { className: 'edit-title', value: task.title, rows: 1, maxLength: 5000, ariaLabel: 'Task', onkeydown: keys });
  const notes = h('textarea', { className: 'edit-notes', value: task.notes, rows: 2, maxLength: 100000, placeholder: 'Notes', ariaLabel: 'Notes', onkeydown: keys });
  const editor = h('div', { className: 'task editing' },
    h('div', { className: 'fields' }, title, notes,
      h('div', { className: 'actions' },
        h('button', { className: 'danger', onclick: () => { endEdit(); remove('tasks', task.id, task.title); } }, 'Delete'),
        h('button', { className: 'primary', onclick: () => endEdit() }, 'Done editing'))));
  const here = document.contains(el) ? el : document.querySelector(`.task[data-id="${task.id}"]`);
  if (!here) return;
  here.replaceWith(editor);
  editing = { id: task.id, title, notes, editor };
  title.focus();
  title.setSelectionRange(title.value.length, title.value.length);
}

function saveEdit() {
  const task = editing && data.tasks.get(editing.id);
  if (!task) return;
  const fields = {};
  const title = editing.title.value.replace(/\s*\n\s*/g, ' ').trim();
  if (title && title !== task.title) fields.title = title;
  if (editing.notes.value !== task.notes) fields.notes = editing.notes.value;
  if (Object.keys(fields).length) update('tasks', task.id, fields);
}

function endEdit({ save = true } = {}) {
  if (!editing) return;
  if (save) saveEdit();
  editing = null;
  render();
}

// Clicking anywhere else saves. This runs before the click does its own thing.
document.addEventListener('click', (e) => {
  if (editing && !editing.editor.contains(e.target)) endEdit();
}, true);
// Leaving the tab saves too, but keeps the editor open.
document.addEventListener('visibilitychange', () => { if (document.hidden) saveEdit(); });
addEventListener('pagehide', saveEdit);

// ---- Menus, dialog, undo message ----

function showMenu(button, items) {
  const menu = $('#menu');
  menu.replaceChildren(...items.map(([label, action]) =>
    h('button', { role: 'menuitem', onclick: () => { menu.hidePopover(); action(); } }, label)));
  menu.showPopover();
  const box = button.getBoundingClientRect();
  menu.style.left = `${Math.min(box.left, innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${Math.min(box.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`;
  menu.firstChild.focus();
}

// Asks for a name (and optionally a folder). Resolves to null if cancelled.
function ask({ title, name = '', folderId }) {
  const dialog = $('#dialog');
  $('#dialog-title').textContent = title;
  $('#dialog-name').value = name;
  $('#dialog-folder-row').hidden = !folderId;
  $('#dialog-folder').replaceChildren(...getFolders().map((f) =>
    h('option', { value: f.id, selected: f.id === folderId }, f.name)));
  dialog.returnValue = '';
  dialog.showModal();
  $('#dialog-name').select();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const value = $('#dialog-name').value.trim();
      resolve(dialog.returnValue === 'ok' && value ? { name: value, folderId: $('#dialog-folder').value } : null);
    }, { once: true });
  });
}
$('#dialog-cancel').onclick = () => $('#dialog').close();

let toastTimer;
function toast(message, undo) {
  const hide = () => { $('#toast').hidden = true; };
  $('#toast').replaceChildren(
    h('span', {}, message),
    undo ? h('button', { onclick: () => { hide(); undo(); } }, 'Undo') : '');
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, 8000);
}

const short = (text) => (text.length > 40 ? `${text.slice(0, 40)}…` : text);

// ---- Actions ----

function remove(table, id, label) {
  update(table, id, { deleted_at: Date.now() });
  toast(`Deleted “${short(label)}”`, () => update(table, id, { deleted_at: null }));
}

async function newFolder() {
  const answer = await ask({ title: 'New folder' });
  if (answer) create('folders', { name: answer.name, position: bottomOf(getFolders()) });
}

async function newList(folderId) {
  const answer = await ask({ title: 'New list', folderId });
  if (!answer) return;
  setCollapsed(answer.folderId, false);
  openList(create('lists', {
    folder_id: answer.folderId, name: answer.name, position: bottomOf(listsIn(answer.folderId)),
  }));
}

async function rename(table, row) {
  const answer = await ask({ title: 'Rename', name: row.name });
  if (answer && answer.name !== row.name) update(table, row.id, { name: answer.name });
}

// Copies the open tasks of a list into a new one. Remembers the last folder used,
// because copies of a template usually all go to the same place.
async function duplicate(list) {
  const last = localStorage.getItem('tm.duplicate-folder');
  const folderId = getFolders().some((f) => f.id === last) ? last : list.folder_id;
  const answer = await ask({ title: `Duplicate “${short(list.name)}”`, name: list.name, folderId });
  if (!answer) return;
  localStorage.setItem('tm.duplicate-folder', answer.folderId);
  setCollapsed(answer.folderId, false);
  const tasks = openTasks(list.id);
  const id = create('lists', {
    folder_id: answer.folderId, name: answer.name, position: bottomOf(listsIn(answer.folderId)),
  });
  tasks.forEach((t, i) => create('tasks', { list_id: id, title: t.title, notes: t.notes, position: i }));
  openList(id);
}

function archive(list) {
  update('lists', list.id, { archived_at: Date.now() });
  toast(`Archived “${short(list.name)}”`, () => update('lists', list.id, { archived_at: null }));
}

const folderMenu = (button, folder) => showMenu(button, [
  ['New list', () => newList(folder.id)],
  ['Rename', () => rename('folders', folder)],
  ['Delete folder and its lists', () => remove('folders', folder.id, folder.name)],
]);

const listMenu = (button, list) => showMenu(button, [
  ['Rename', () => rename('lists', list)],
  ['Duplicate', () => duplicate(list)],
  ['Archive', () => archive(list)],
  ['Delete', () => remove('lists', list.id, list.name)],
]);

function drop({ kind, id, before, list, folder }) {
  endEdit(); // an open editor stops the list from redrawing, so the move wouldn't show
  const others = (rows) => rows.filter((r) => r.id !== id);
  if (kind === 'folder') {
    update('folders', id, { position: positionBefore('folders', others(getFolders()), before) });
  } else if (kind === 'list') {
    const position = positionBefore('lists', others(listsIn(folder)), before);
    update('lists', id, { folder_id: folder, position });
  } else if (list) {
    const task = data.tasks.get(id);
    const from = { list_id: task.list_id, position: task.position };
    update('tasks', id, { list_id: list, position: topOf(openTasks(list)) });
    toast(`Moved to “${short(data.lists.get(list).name)}”`, () => update('tasks', id, from));
  } else {
    const siblings = others(openTasks(data.tasks.get(id).list_id));
    update('tasks', id, { position: positionBefore('tasks', siblings, before) });
  }
}

// ---- Archive and trash ----

// Loads a page from the server, unless the user has already moved on.
async function renderPage(title, path, draw) {
  const asked = view;
  setTitle(title);
  if ($('#content').dataset.page !== location.hash) $('#content').replaceChildren();
  $('#content').dataset.page = location.hash;
  try {
    const result = await api(path);
    if (view === asked && !editing) $('#content').replaceChildren(...draw(result));
  } catch {
    if (view === asked) $('#content').replaceChildren(h('p', { className: 'empty' }, 'Couldn’t load this. Check your connection.'));
  }
}

const when = (time) => new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const emptyNote = (text) => [h('p', { className: 'empty' }, text)];

function restoreRow(table, row) {
  const fields = { deleted_at: null, ...(table === 'lists' && { archived_at: null }) };
  if (table === 'lists' && row.folder_deleted_at) {
    // Its folder is in the trash, so it needs somewhere else to go.
    const folder = getFolders()[0];
    fields.folder_id = folder?.id ?? create('folders', { name: row.folder_name, position: 0 });
  }
  update(table, row.id, fields);
  toast(`Restored “${short(row.name ?? row.title)}”`);
}

const savedRow = (table, row, detail, href) => h('div', { className: 'saved-row' },
  h(href ? 'a' : 'span', { className: 'name', ...(href && { href }) }, row.name ?? row.title),
  h('span', { className: 'detail' }, detail),
  h('button', {
    onclick: (e) => { e.currentTarget.closest('.saved-row').remove(); restoreRow(table, row); },
  }, 'Restore'));

function renderArchive() {
  return renderPage('Archive', '/api/archive', ({ lists }) => (lists.length
    ? lists.map((l) => savedRow('lists', l, `${l.folder_name} · ${when(l.archived_at)}`, `#archive/${l.id}`))
    : emptyNote('Archived lists show up here.')));
}

function renderArchivedList() {
  return renderPage('Archived list', `/api/lists/${view.id}/tasks`, ({ tasks }) => [
    h('p', {}, h('a', { href: '#archive' }, '← Archive')),
    ...tasks.sort((a, b) => Boolean(a.done_at) - Boolean(b.done_at) || byPosition(a, b)).map((t) =>
      h('div', { className: `task${t.done_at ? ' done' : ''} read-only` }, h('span', { className: 'circle' }),
        h('div', { className: 'text' }, h('div', { className: 'title' }, ...linkify(t.title)),
          t.notes && h('div', { className: 'notes' }, ...linkify(t.notes))))),
  ]);
}

function renderTrash() {
  return renderPage('Trash', '/api/trash', ({ folders, lists, tasks }) => {
    const rows = [
      ...folders.map((r) => ['folders', r, 'Folder']),
      ...lists.map((r) => ['lists', r, `List in ${r.folder_name}`]),
      ...tasks.map((r) => ['tasks', r, `Task in ${r.list_name}`]),
    ].sort((a, b) => b[1].deleted_at - a[1].deleted_at);
    return rows.length
      ? rows.map(([table, row, what]) => savedRow(table, row, `${what} · ${when(row.deleted_at)}`))
      : emptyNote('Deleted things show up here.');
  });
}

// ---- Save status ----

function renderStatus() {
  const { state, waiting, rejected } = status;
  const changes = `${waiting} change${waiting === 1 ? '' : 's'}`;
  const messages = {
    loading: 'Loading…',
    saving: 'Saving…',
    saved: rejected ? `${rejected} not saved` : 'Saved',
    error: waiting ? `${changes} not saved yet. Retrying…` : 'Can’t reach the server. Retrying…',
    'signed-out': 'Signed out. ',
  };
  const el = $('#status');
  const problem = state === 'error' || state === 'signed-out' || rejected > 0;
  el.className = problem ? 'problem' : '';
  el.title = rejected ? 'The server refused a change. It is kept in this browser; see the console.' : '';
  el.replaceChildren(messages[state], state === 'signed-out' ? h('button', { onclick: () => location.reload() }, 'Sign in') : '');
  document.body.classList.toggle('has-problem', problem);
}

// ---- Start ----

function navigate() {
  endEdit();
  view = readHash();
  if (view.name === 'list' && view.id) localStorage.setItem('tm.last-list', view.id);
  showDone = false;
  document.body.classList.remove('sidebar-open');
  render();
  $('main').scrollTop = 0;
}

$('#add').onsubmit = (e) => {
  e.preventDefault();
  const title = $('#add-input').value.trim();
  const list = currentList();
  if (!title || !list) return;
  $('#add-input').value = '';
  create('tasks', { list_id: list.id, title, position: topOf(openTasks(list.id)) });
};
$('#new-folder').onclick = newFolder;
$('#list-menu').onclick = (e) => { const list = currentList(); if (list) listMenu(e.currentTarget, list); };
$('#open-sidebar').onclick = () => document.body.classList.toggle('sidebar-open');
$('main').addEventListener('click', (e) => {
  if (!e.target.closest('#open-sidebar')) document.body.classList.remove('sidebar-open');
});
addEventListener('hashchange', navigate);

initDrag({
  onDrop: drop,
  onEnd: () => { if (stale) render(); },
  onHoverFolder: (id) => {
    if (!collapsed.has(id)) return;
    setCollapsed(id, false);
    document.querySelector(`.folder[data-id="${id}"]`)?.classList.remove('collapsed');
  },
});

subscribe((what) => {
  renderStatus();
  // Archive and trash are drawn from the server, so local changes only affect the sidebar.
  if (what === 'data') {
    if (view.name === 'list') render(); else if (!isDragging()) renderSidebar();
  }
});
view = readHash();
renderStatus();
render();
start();
