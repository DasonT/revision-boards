// The notebook overview. Only render thumbnails near the visible part of the
// grid, one per frame, so opening a long notebook doesn't freeze the page.
import { PAGE } from './notebook.js';

const $ = (id) => document.getElementById(id);
const dots = (xs, ys) => xs.map((x) => ys.map((y) => `<circle cx="${x}" cy="${y}" r="1.7"/>`).join('')).join('');
const grip = dots([9, 15], [5, 12, 19]), more = dots([5, 12, 19], [12]);

export function pageBrowser(board, { edit, jump, undo, redo }) {
  const panel = $('pages'), grid = $('page-list'), menu = $('page-actions'), confirm = $('delete-page');
  const guide = $('page-guide').firstElementChild, cancel = $('page-guide').lastElementChild;
  const nearby = new Set(), waiting = new Set();
  let current, chosen, swap = null, drag = null, painting = false;
  const count = () => board.sheetCount;
  const index = (el) => Number(el.closest('.page-tile').dataset.index);

  function paint() {
    if (painting || !waiting.size) return;
    painting = true;
    requestAnimationFrame(async () => {
      const [img] = waiting;
      if (img) {
        waiting.delete(img);
        try {
          const src = await board.thumbnail(index(img));
          if (panel.open && nearby.has(img)) img.src = src;
        } catch {
          // A failed canvas or picture shouldn't prevent navigation.
          img.alt = 'Preview unavailable';
        } finally {
          painting = false;
          paint();
        }
      } else painting = false;
    });
  }
  const watch = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && panel.open && grid.contains(target)) {
        nearby.add(target);
        waiting.add(target);
      } else {
        nearby.delete(target);
        waiting.delete(target);
        target.removeAttribute('src');
      }
    }
    paint();
  }, { root: grid, rootMargin: '180px' });

  // Incoming strokes should not interrupt a drag or dismiss a page menu.
  function refresh(ink, gone) {
    if (!panel.open) return;
    if (grid.childElementCount !== count()) return draw();
    for (const img of nearby) {
      const top = index(img) * PAGE.step;
      const touches = (s) => s.box[3] > top && s.box[1] < top + PAGE.h;
      if (ink.some(touches) || gone.some(touches)) waiting.add(img);
    }
    paint();
  }

  function highlight(i) {
    swap = i;
    cancel.hidden = i === null;
    guide.textContent = i === null ? 'Drag a handle to reorder. Use ••• for more options.' : `Choose a page to swap with page ${i + 1}.`;
    for (const tile of grid.children) {
      const j = index(tile);
      tile.classList.toggle('current', j === (swap ?? current));
      const label = i === null ? `Open page ${j + 1}` : i === j ? 'Cancel swap' : `Swap page ${i + 1} with page ${j + 1}`;
      tile.querySelector('.page-paper').setAttribute('aria-label', label);
      tile.querySelector('.more').disabled = i !== null;
    }
    $('add-page').disabled = i !== null;
  }

  function dismiss() {
    if (menu.matches(':popover-open')) menu.hidePopover();
    if (confirm.open) confirm.close();
    stopDrag();
  }

  function draw(focus = board.page) {
    if (!panel.open) return;
    dismiss();
    watch.disconnect();
    nearby.clear();
    waiting.clear();
    const n = count();
    current = Math.min(n - 1, focus);
    $('pages-total').textContent = n;
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < n; i++) {
      const tile = document.createElement('div');
      tile.className = 'page-tile';
      tile.dataset.index = i;
      tile.innerHTML = `<button class="page-paper" aria-current="${i === current}">
        <img alt="" draggable="false"></button>
        <div class="sheet-info">
          <span class="grip" title="Drag to reorder"><svg viewBox="0 0 24 24" aria-hidden="true">${grip}</svg></span>
          <span>${i + 1}</span>
          <button class="more" aria-label="Page ${i + 1} options" aria-controls="page-actions">
            <svg viewBox="0 0 24 24" aria-hidden="true">${more}</svg>
          </button>
        </div>`;
      fragment.append(tile);
    }
    grid.replaceChildren(fragment);
    highlight(null);
    grid.children[current].scrollIntoView({ block: 'nearest' });
    for (const img of grid.querySelectorAll('img')) watch.observe(img);
  }

  function actions(button, i) {
    chosen = i;
    const disable = (action, off) => menu.querySelector(`[data-action="${action}"]`).disabled = off;
    disable('earlier', i === 0);
    disable('later', i === count() - 1);
    disable('swap', count() < 2);
    disable('delete', count() === 1 && !board.strokes.length);
    menu.showPopover();
    const rect = button.getBoundingClientRect();
    const limit = (v, max) => Math.max(10, Math.min(max - 10, v)) + 'px';
    menu.style.left = limit(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth);
    menu.style.top = limit(rect.bottom + menu.offsetHeight < innerHeight ? rect.bottom : rect.top - menu.offsetHeight, innerHeight - menu.offsetHeight);
    menu.firstElementChild.focus({ preventScroll: true });
  }

  grid.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const i = index(button);
    if (button.matches('.more')) return actions(button, i);
    if (swap !== null) return i === swap ? highlight(null) : edit('swap', swap, i);
    panel.close();
    jump(i);
  });

  menu.addEventListener('click', (e) => {
    const action = e.target.dataset.action;
    if (!action) return;
    menu.hidePopover();
    if (action === 'swap') {
      highlight(chosen);
      return grid.children[chosen].querySelector('.page-paper').focus({ preventScroll: true });
    }
    if (action === 'delete') {
      $('delete-page-title').textContent = `Delete page ${chosen + 1}?`;
      return confirm.showModal();
    }
    if (action === 'earlier' || action === 'later') return edit('move', chosen, chosen + (action === 'earlier' ? -1 : 1));
    if (action === 'duplicate') return edit('duplicate', chosen);
    edit('insert', chosen + (action === 'after' ? 1 : 0));
  });
  confirm.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    confirm.close();
    if (e.submitter?.value === 'delete') edit('delete', chosen);
  });
  cancel.onclick = () => highlight(null);
  $('add-page').onclick = () => edit('insert', count());
  $('pages-done').onclick = () => panel.close();
  for (const [id, act] of [['undo', undo], ['redo', redo]]) {
    const button = $('page-' + id);
    button.append($(id).querySelector('svg').cloneNode(true));
    button.onclick = act;
  }

  // A finger can scroll over the paper and reorder with the dotted grip.
  // A mouse can also lift the page itself.
  grid.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.grip');
    if (e.button !== 0 || swap !== null || drag || (!grip && !(e.pointerType === 'mouse' && e.target.closest('.page-paper')))) return;
    const tile = e.target.closest('.page-tile');
    drag = { id: e.pointerId, tile, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY };
    if (grip) grid.setPointerCapture(e.pointerId);
  });

  function target() {
    const { x, y } = drag, rect = grid.getBoundingClientRect();
    const next = document.elementFromPoint(x, Math.max(rect.top + 4, Math.min(rect.bottom - 4, y)))?.closest('.page-tile');
    if (!next || next === drag.target) return;
    drag.target?.classList.remove('target');
    drag.target = next;
    next.classList.add('target');
  }

  function scroll() {
    if (!drag?.ghost) return;
    const rect = grid.getBoundingClientRect();
    const dy = Math.max(0, drag.y - rect.bottom + 46) - Math.max(0, rect.top + 46 - drag.y);
    if (dy) {
      grid.scrollTop += Math.max(-18, Math.min(18, dy / 3));
      target();
    }
    drag.frame = requestAnimationFrame(scroll);
  }

  grid.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.ghost) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
      grid.setPointerCapture(e.pointerId);
      const paper = drag.tile.querySelector('.page-paper'), rect = paper.getBoundingClientRect();
      drag.ghost = paper.cloneNode(true);
      drag.ghost.classList.add('floating');
      drag.ghost.inert = true;
      drag.ghost.style.width = rect.width + 'px';
      drag.dx = drag.startX - rect.left;
      drag.dy = drag.startY - rect.top;
      drag.tile.classList.add('dragging');
      panel.append(drag.ghost);
      scroll();
    }
    drag.ghost.style.left = (drag.x - drag.dx) + 'px';
    drag.ghost.style.top = (drag.y - drag.dy) + 'px';
    target();
  });

  function stopDrag() {
    if (!drag) return;
    cancelAnimationFrame(drag.frame);
    drag.tile.classList.remove('dragging');
    drag.target?.classList.remove('target');
    drag.ghost?.remove();
    drag = null;
  }

  window.addEventListener('pointerup', (e) => {
    if (drag?.id !== e.pointerId) return;
    const { tile, target } = drag;
    stopDrag();
    if (target && target !== tile) edit('move', index(tile), index(target));
  });
  window.addEventListener('pointercancel', (e) => { if (drag?.id === e.pointerId) stopDrag(); });
  panel.addEventListener('cancel', (e) => {
    if (swap !== null) {
      e.preventDefault();
      highlight(null);
    }
  });
  panel.addEventListener('close', () => {
    if (panel.open) return;
    dismiss();
    watch.disconnect();
    nearby.clear();
    waiting.clear();
    grid.replaceChildren();
  });

  return {
    open() { panel.showModal(); draw(); },
    close() { panel.close(); },
    draw,
    refresh,
    message(text) { guide.textContent = text; },
  };
}
