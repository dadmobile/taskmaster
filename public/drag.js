// Dragging for tasks, lists and folders with the mouse (or trackpad).
// Elements opt in with data-drag="task|list|folder" and data-id.
// Where things can go:
//   task   -> between tasks in #open-tasks, or onto a list in the sidebar
//   list   -> between lists, or onto a folder
//   folder -> between folders

const START_DISTANCE = 5;
const EDGE = 40;

// TEMPORARY: records how each press on a row ended, to find out why some drags do nothing.
// No names or task text. It goes to ~/.taskmaster/server.log; remove with POST /api/debug.
const log = (entry) => fetch('/api/debug', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(entry), keepalive: true,
}).catch(() => {});

function logDrag(dropped, why) {
  const { kind, ghost, target, startX, startY, x = startX, y = startY, startedAt, grabbed, redrawn } = drag;
  const under = document.elementFromPoint(x, y);
  log({
    end: why ?? (!ghost ? 'click' : target && target.mark !== 'drop-none' ? 'moved' : 'no target'),
    kind, grabbed, redrawn,
    ms: Date.now() - startedAt, dx: Math.round(x - startX), dy: Math.round(y - startY),
    mark: target?.mark, under: under && `${under.tagName}.${under.className}`,
    over: under?.closest('[data-drag]')?.dataset.drag,
    editing: Boolean(document.querySelector('.task.editing')),
  });
}

let drag = null;
export const isDragging = () => Boolean(drag?.ghost);

export function initDrag({ onDrop, onEnd, onHoverFolder }) {
  document.addEventListener('dragstart', (e) => e.preventDefault()); // no native link dragging

  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') return;
    const el = e.target.closest('[data-drag]');
    if (!el) return;
    if (e.button !== 0) return log({ end: 'other button', button: e.button });
    // A row can be grabbed anywhere, even by its circle or a link. Only its menu buttons can't.
    if (e.target.closest('input, textarea, button:not(.circle), dialog')) return;
    drag = {
      el, kind: el.dataset.drag, id: el.dataset.id, startX: e.clientX, startY: e.clientY,
      startedAt: Date.now(), grabbed: e.target.className || e.target.tagName,
    };
  });

  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!(e.buttons & 1)) return finish(false, 'button not held');
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.ghost) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < START_DISTANCE) return;
      if (!begin(e.pointerId)) return;
    }
    track();
  });

  document.addEventListener('pointerup', () => finish(true));
  document.addEventListener('pointercancel', () => finish(false, 'pointercancel'));
  addEventListener('blur', () => finish(false, 'blur'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isDragging()) { e.stopPropagation(); finish(false, 'escape'); }
  }, true);

  function begin(pointerId) {
    // The list may have been redrawn since the press, so find the row again.
    if (!drag.el.isConnected) {
      drag.redrawn = true;
      drag.el = document.querySelector(`.${drag.kind === 'task' ? 'task' : 'row'}[data-drag][data-id="${drag.id}"]`);
      if (!drag.el) { drag = null; return false; }
    }
    const { el } = drag;
    const box = el.getBoundingClientRect();
    const ghost = el.cloneNode(true);
    ghost.classList.add('ghost');
    ghost.style.width = `${Math.min(box.width, 420)}px`;
    document.body.append(ghost);
    drag.ghost = ghost;
    drag.ghostMiddle = ghost.offsetHeight / 2;
    el.classList.add('dragging');
    document.body.classList.add('is-dragging');
    el.setPointerCapture(pointerId); // keep tracking outside the window
    requestAnimationFrame(autoScroll);
    return true;
  }

  function track() {
    // Level with the pointer, because that is what decides where it lands.
    drag.ghost.style.transform = `translate(${drag.x + 12}px, ${drag.y - drag.ghostMiddle}px)`;
    setTarget(findTarget());
  }

  function setTarget(target) {
    drag.target?.el.classList.remove(drag.target.mark);
    drag.target = target;
    target?.el.classList.add(target.mark);

    const folder = target?.hoverFolder;
    if (folder !== drag.hoverFolder) {
      clearTimeout(drag.hoverTimer);
      drag.hoverFolder = folder;
      if (folder) drag.hoverTimer = setTimeout(() => onHoverFolder(folder), 500);
    }
  }

  function findTarget() {
    const under = document.elementFromPoint(drag.x, drag.y);
    if (!under) return null;
    const folder = under.closest('.folder');
    const row = under.closest('.row');

    if (drag.kind === 'task') {
      if (row?.dataset.drag === 'list') {
        if (row.dataset.id === drag.el.dataset.list) return null;
        return { el: row, mark: 'drop-into', list: row.dataset.id };
      }
      if (row?.dataset.drag === 'folder') {
        return { el: row, mark: 'drop-none', hoverFolder: row.dataset.id };
      }
      if (under.closest('main')) return between([...document.querySelectorAll('#open-tasks > .task')]);
      return null;
    }

    if (drag.kind === 'list') {
      if (row?.dataset.drag === 'list') {
        const spot = between([...folder.querySelectorAll('.row[data-drag="list"]')]);
        return spot && { ...spot, folder: folder.dataset.id };
      }
      if (row?.dataset.drag === 'folder') {
        return { el: row, mark: 'drop-into', folder: row.dataset.id, before: null, hoverFolder: row.dataset.id };
      }
      return null;
    }

    return under.closest('#sidebar') ? between([...document.querySelectorAll('.folder')]) : null;
  }

  // The gap nearest the pointer: before some element, or after the last one.
  function between(elements) {
    if (!elements.length) return null;
    const boxes = elements.map((el) => el.getBoundingClientRect());
    let index = boxes.findIndex((box) => drag.y < box.top + box.height / 2);
    if (index === -1) index = elements.length;
    // Next to the item being dragged, the nearest gap would leave it where it is. So
    // anywhere on a neighbour means "past it", and only its own spot means "don't move".
    const own = elements.findIndex((el) => el.dataset.id === drag.id);
    if (own !== -1) {
      if (index === own && own > 0 && drag.y < boxes[own].top) index--;
      else if (index === own + 1 && index < elements.length && drag.y > boxes[own].bottom) index++;
      if (index === own || index === own + 1) return null;
    }
    const next = elements[index];
    return next
      ? { el: next, mark: 'drop-before', before: next.dataset.id }
      : { el: elements.at(-1), mark: 'drop-after', before: null };
  }

  function autoScroll() {
    if (!isDragging()) return;
    for (const el of document.querySelectorAll('#sidebar-scroll, main')) {
      const box = el.getBoundingClientRect();
      if (drag.x < box.left || drag.x > box.right) continue;
      const before = el.scrollTop;
      if (drag.y < box.top + EDGE) el.scrollTop -= 10;
      else if (drag.y > box.bottom - EDGE) el.scrollTop += 10;
      if (el.scrollTop !== before) track();
    }
    requestAnimationFrame(autoScroll);
  }

  function finish(dropped, why) {
    if (!drag) return;
    const { el, ghost, target, kind, id, hoverTimer } = drag;
    logDrag(dropped, why);
    clearTimeout(hoverTimer);
    drag = null;
    if (!ghost) return; // it was just a click
    ghost.remove();
    el.classList.remove('dragging');
    target?.el.classList.remove(target.mark);
    document.body.classList.remove('is-dragging');

    // The browser still sends a click after a drag; don't let it open anything.
    const swallow = (e) => { e.preventDefault(); e.stopPropagation(); };
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, true), 0);

    if (dropped && target && target.mark !== 'drop-none' && target.before !== id) {
      onDrop({ kind, id, ...target });
    }
    onEnd();
  }
}
