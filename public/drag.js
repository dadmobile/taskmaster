// Dragging for tasks, lists and folders with the mouse (or trackpad).
// Elements opt in with data-drag="task|list|folder" and data-id.
// Where things can go:
//   task   -> between tasks in #open-tasks, or onto a list in the sidebar
//   list   -> between lists, or onto a folder
//   folder -> between folders

const START_DISTANCE = 5;
const EDGE = 40;

let drag = null;
export const isDragging = () => Boolean(drag?.ghost);

export function initDrag({ onDrop, onEnd, onHoverFolder }) {
  document.addEventListener('dragstart', (e) => e.preventDefault()); // no native link dragging

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    if (e.target.closest('input, textarea, button, dialog, .link')) return;
    const el = e.target.closest('[data-drag]');
    if (!el) return;
    drag = { el, kind: el.dataset.drag, id: el.dataset.id, startX: e.clientX, startY: e.clientY };
  });

  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!(e.buttons & 1)) return finish(false);
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.ghost) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < START_DISTANCE) return;
      begin(e.pointerId);
    }
    track();
  });

  document.addEventListener('pointerup', () => finish(true));
  document.addEventListener('pointercancel', () => finish(false));
  addEventListener('blur', () => finish(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isDragging()) { e.stopPropagation(); finish(false); }
  }, true);

  function begin(pointerId) {
    const { el } = drag;
    const box = el.getBoundingClientRect();
    const ghost = el.cloneNode(true);
    ghost.classList.add('ghost');
    ghost.style.width = `${Math.min(box.width, 420)}px`;
    document.body.append(ghost);
    drag.ghost = ghost;
    el.classList.add('dragging');
    document.body.classList.add('is-dragging');
    el.setPointerCapture(pointerId); // keep tracking outside the window
    requestAnimationFrame(autoScroll);
  }

  function track() {
    drag.ghost.style.transform = `translate(${drag.x + 12}px, ${drag.y + 8}px)`;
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
    const next = elements.find((el) => {
      const box = el.getBoundingClientRect();
      return drag.y < box.top + box.height / 2;
    });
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

  function finish(dropped) {
    if (!drag) return;
    const { el, ghost, target, kind, id, hoverTimer } = drag;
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
