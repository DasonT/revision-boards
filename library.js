// The home page: someone's boards, notebooks and folders, the codes they are waiting
// on, and the people waiting for them.

import { ask } from './account.js';

const $ = (id) => document.getElementById(id);
const make = (tag, props = {}, ...inside) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...inside);
  return el;
};
const icon = (d) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  return t.content.firstChild;
};
const DOTS = 'M5 12h.01M12 12h.01M19 12h.01';
const TOP = 'My library';
const HOLD = 350; // ms a finger rests on a card before it lifts

export const called = (b) => b.name || (b.kind === 'notebook' ? 'Untitled notebook' : 'Untitled whiteboard');

function dayOf(time) {
  const day = (t) => new Date(t).toDateString();
  if (!time || day(time) === day(Date.now())) return 'Today';
  if (day(time) === day(Date.now() - 86400000)) return 'Yesterday';
  return new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export class Library {
  folders = [];
  asked = []; // codes the owner has yet to answer
  wanting = []; // people we have yet to answer: { board, name, kind, person, email }
  at = null; // folder id, 'trash', or null at the top
  shown = false;

  #trashReady = null; // the server can list and permanently delete trashed boards
  #pending = new Set();
  #known = false; // have we heard from the database, now or on an earlier visit?
  #stamp = 0; // goes up with every change made here
  #drawn = '';
  #pictures = new Map(); // board -> which picture we have

  /** on = { open(id, settings), go(folder), toast(text, label, act), wants(newcomers), inn(board) } */
  constructor(person, shelf, on) {
    Object.assign(this, { person, shelf, on, key: `library-${person.id}` });
    try {
      const { folders, asked, wanting } = JSON.parse(localStorage.getItem(this.key));
      Object.assign(this, { folders, asked, wanting });
      this.#known = true;
    } catch {}
    this.#listen();
  }

  folder(id) {
    return this.folders.find((f) => f.id === id);
  }

  /* ----- keeping up ----- */

  /** Hear what is new: boards from other devices, answers and people asking. */
  async pull() {
    const { online } = this.shelf, stamp = this.#stamp;
    const r = await ask('board_mine');
    if (stamp !== this.#stamp) return; // it may be from before what was just done here
    this.#trashReady = Array.isArray(r.trash);
    this.shelf.merge([...r.boards, ...(r.trash ?? [])], online);
    const before = this;
    const seen = new Set(before.wanting.map((w) => w.board + w.person));
    const news = r.wanting.filter((w) => !seen.has(w.board + w.person));
    const answered = before.asked.filter((code) => !r.asked.includes(code));
    Object.assign(this, { folders: r.folders, asked: r.asked, wanting: r.wanting });
    this.#known = true;
    this.#keep();
    for (const code of answered) {
      const b = r.boards.find((b) => b.code === code);
      if (b) this.on.inn(b);
      else this.on.toast(`You can’t join ${code}. The owner said no, or the board is gone.`);
    }
    this.on.wants(news);
    await this.#fetchPictures(this.at === 'trash' ? r.trash ?? [] : r.boards);
    if (this.shown) await this.draw();
  }

  #keep() {
    const { folders, asked, wanting } = this;
    try {
      localStorage.setItem(this.key, JSON.stringify({ folders, asked, wanting }));
    } catch {}
  }

  async #fetchPictures(boards) {
    const need = [];
    for (const { id, pv } of boards) {
      if (!pv || this.#pictures.get(id) === pv) continue;
      const p = await this.shelf.preview(id);
      if (p && (p.pv === pv || p.pv === null)) this.#pictures.set(id, pv); // ours is that one, or newer
      else need.push(id);
    }
    for (let i = 0; i < need.length; i += 40) {
      for (const { id, src, pv } of await ask('board_previews', { boards: need.slice(i, i + 40) })) {
        await this.shelf.setPreview(id, src, pv);
        this.#pictures.set(id, pv);
      }
    }
  }

  /** Do something here at once, and then online. */
  async #change(act, call, args) {
    this.#stamp++;
    act?.();
    this.#keep();
    if (this.shown) this.draw();
    try {
      const r = await ask(call, args);
      this.#stamp++;
      await this.pull().catch(() => {});
      return r;
    } catch (e) {
      this.#stamp++;
      this.on.toast(navigator.onLine === false || !e.status ? 'You’re offline. Connect to the internet, then try again.' : 'That didn’t work. Try again.');
      await this.pull().catch(() => {});
      return undefined;
    }
  }

  /* ----- showing it ----- */

  async draw(again = false) {
    const { shelf } = this;
    await shelf.ready;
    const trash = this.at === 'trash';
    if (!trash && this.at && this.#known && !this.folder(this.at)) this.at = null; // it was deleted
    const all = shelf.list(), known = new Set(this.folders.map((f) => f.id));
    const within = (id) => all.filter((b) => (known.has(b.folder) ? b.folder : null) === id);
    const inside = (id) => this.folders.filter((f) => (known.has(f.inside) ? f.inside : null) === id);
    const at = this.at, folders = inside(at), boards = trash ? shelf.trash() : within(at);
    const pictures = await Promise.all(boards.map((b) => shelf.preview(b.id)));
    if (!this.shown || this.#lift?.up || this.at !== at) return;

    const state = JSON.stringify([at, this.folders, this.asked, this.wanting, this.#trashReady,
      all.map((b) => [b.id, b.name, b.folder, b.kind, b.people, b.role, dayOf(b.changed)]),
      boards.map((b) => [b.id, b.changed, b.trashed, b.name, b.folder]), pictures.map((p) => p?.src.length)]);
    if (state === this.#drawn && !again) return;
    this.#drawn = state;

    const first = !this.at && !all.length && !this.folders.length && !this.asked.length && !this.wanting.length;
    $('home').className = first ? 'first' : '';
    $('backup').hidden = $('trash').hidden = trash;
    $('join').hidden = $('asks').hidden = $('list').hidden = trash;
    $('bin').hidden = !trash;
    if (trash) return this.#drawTrash(boards, pictures);
    this.#trail(first);

    $('asks').replaceChildren(
      ...this.wanting.map((w) => make('li', {},
        make('span', {}, make('b', { textContent: w.email }), ` wants to join ${called(w)}`),
        make('button', { className: 'main', textContent: 'Let in', onclick: () => this.answer(w, true) }),
        make('button', { className: 'soft', textContent: 'Decline', onclick: () => this.answer(w, false) }))),
      ...this.asked.map((code) => make('li', {},
        make('span', {}, 'Waiting for the owner of ', make('b', { textContent: code }), ' to let you in'),
        make('button', { className: 'soft', textContent: 'Cancel', onclick: () => this.#change(() => (this.asked = this.asked.filter((c) => c !== code)), 'board_unask', { code }) }))),
    );

    $('list').replaceChildren($('new'), ...folders.map((f) => {
      const n = within(f.id).length + inside(f.id).length;
      return this.#card('folder', f.id, f.name, n === 1 ? '1 item' : n ? `${n} items` : 'Empty', make('i', { className: 'folder' }), () => this.on.go(f.id));
    }), ...boards.map((b, i) => {
      const sheet = make('i', { className: `sheet ${b.kind === 'notebook' ? 'book' : ''}` });
      if (pictures[i]) sheet.append(make('img', { alt: '', decoding: 'sync', draggable: false, src: pictures[i].src }));
      else if (b.kind === 'notebook') sheet.append(make('u'));
      const when = dayOf(b.changed);
      return this.#card('board', b.id, called(b), b.people > 1 ? `${when}, shared` : when, sheet, () => this.on.open(b.id));
    }));
  }

  #drawTrash(boards, pictures) {
    $('home').querySelector('h1').textContent = 'Trash';
    $('trail').hidden = false;
    $('trail').replaceChildren(make('button', { textContent: TOP, onclick: () => this.on.go(null) }));
    $('bin-note').textContent = boards.length ? 'Restore a board to its folder or delete it forever.'
      : this.#trashReady === null ? 'Connect to see all boards in Trash.'
      : this.#trashReady ? 'Trash is empty.' : 'Trash needs a database update.';
    $('discarded').replaceChildren(...boards.map((b, i) => {
      const title = called(b), kind = b.kind === 'notebook' ? 'Notebook' : 'Whiteboard';
      const preview = make('i', { className: 'sheet' });
      if (pictures[i]) preview.append(make('img', { alt: '', src: pictures[i].src }));
      const note = [kind, this.folder(b.folder)?.name, dayOf(Date.parse(b.trashed))].filter(Boolean).join(' · ');
      const label = make('div', {}, make('b', { textContent: title }), make('small', { textContent: note }));
      const restore = make('button', { className: 'soft', textContent: 'Restore', onclick: () => this.#restore(b) });
      const remove = make('button', { textContent: 'Delete forever', onclick: () => this.#confirm(b) });
      return make('li', {}, preview, label, restore, remove);
    }));
  }

  #card(kind, id, name, note, picture, open) {
    const more = make('button', { className: 'more', ariaLabel: `More for ${name}`, onclick: () => this.#more(kind, id, more) }, icon(DOTS));
    const card = make('article', {}, make('button', { onclick: open }, picture, make('span', { textContent: name }), make('small', { textContent: note })), more);
    card.dataset.kind = kind;
    card.dataset.id = id;
    if (kind === 'folder') card.dataset.drop = id;
    return card;
  }

  /** The way back up, from folder to folder. */
  #trail(first) {
    const path = [];
    for (let f = this.folder(this.at); f && !path.includes(f); f = this.folder(f.inside)) path.unshift(f);
    const up = [{ id: null, name: TOP }, ...path], here = up.pop();
    $('trail').replaceChildren(...up.map((f) => {
      const b = make('button', { textContent: f.name, onclick: () => this.on.go(f.id) });
      b.dataset.drop = f.id ?? '';
      return b;
    }));
    $('trail').hidden = !up.length;
    $('home').querySelector('h1').textContent = first ? 'Start something, or join a friend' : here.name;
  }

  /* ----- doing things to a card ----- */

  #more(kind, id, button) {
    const b = this.shelf.about(id), f = this.folder(id), mine = kind === 'folder' || !b?.online || b.role === 'owner';
    menu(button, [
      ['Rename', () => this.#rename(kind, id)],
      ...(this.folders.length && !(kind === 'folder' && this.folders.length === 1) ? [['Move to a folder', () => this.#move(kind, id)]] : []),
      kind === 'folder' ? ['Delete folder', () => this.#unfolder(f), true] : mine ? ['Move to Trash', () => this.#remove(b), true] : ['Leave', () => this.#leave(b), true],
    ]);
  }

  async #rename(kind, id) {
    const was = kind === 'folder' ? this.folder(id).name : this.shelf.about(id).name ?? '';
    const name = await askName(kind === 'folder' ? 'Rename folder' : 'Rename', was, 'Save');
    if (!name || name === was) return;
    if (kind === 'folder') return this.#change(() => (this.folder(id).name = name), 'board_folder', { folder: id, name });
    const act = () => this.shelf.write(id, { name });
    const { online, v = 0, made = null } = this.shelf.about(id);
    if (online) return this.#change(act, 'board_sync', { board: id, since: v, made, settings: { name } });
    this.shelf.write(id, { name, unsaid: { ...this.shelf.about(id).unsaid, name }, waiting: true });
    this.draw();
  }

  async newFolder() {
    const name = await askName('New folder', '', 'Create');
    if (name) await this.#change(null, 'board_folder', { name, inside: this.at });
  }

  /** Put a board or a folder into a folder, or with null at the top. */
  file(kind, id, to) {
    const thing = kind === 'folder' ? this.folder(id) : this.shelf.about(id);
    const from = (kind === 'folder' ? thing?.inside : thing?.folder) ?? null;
    if (!thing || from === to) return;
    if (kind === 'folder') {
      if (this.#under(id).has(to)) return;
      return this.#change(() => (thing.inside = to), 'board_file', { folder: id, into_folder: to });
    }
    if (thing.online) return this.#change(() => this.shelf.write(id, { folder: to }), 'board_file', { board: id, into_folder: to });
    this.shelf.write(id, { folder: to, unsaid: { ...thing.unsaid, folder: to } });
    this.draw();
  }

  /** This folder and all those in it, however deep. */
  #under(id) {
    const all = new Set([id]);
    for (let n = 0; n !== all.size; ) {
      n = all.size;
      for (const f of this.folders) if (all.has(f.inside)) all.add(f.id);
    }
    return all;
  }

  #move(kind, id) {
    const box = $('mover'), not = kind === 'folder' ? this.#under(id) : new Set();
    const now = (kind === 'folder' ? this.folder(id).inside : this.shelf.about(id).folder) ?? null;
    const rows = [];
    const add = (to, name, deep) => {
      const row = make('button', { textContent: name, disabled: to === now, onclick: () => (box.close(), this.file(kind, id, to)) });
      row.style.setProperty('--deep', deep);
      if (to === now) row.append(make('small', { textContent: 'It’s here' }));
      rows.push(row);
      for (const f of this.folders) if ((f.inside ?? null) === to && !not.has(f.id)) add(f.id, f.name, deep + 1);
    };
    add(null, TOP, 0);
    box.querySelector('h2').textContent = `Move “${kind === 'folder' ? this.folder(id).name : called(this.shelf.about(id))}” to`;
    box.querySelector('div').replaceChildren(...rows);
    box.showModal();
  }

  async #unfolder(f) {
    const full = this.folders.some((o) => o.inside === f.id) || this.shelf.list().some((b) => b.folder === f.id);
    const done = await this.#change(null, 'board_unfolder', { folder: f.id });
    if (done !== undefined && full) this.on.toast('Folder deleted. What was in it has moved up.');
  }

  async #remove(b) {
    if (b.people > 1 && !confirm(`Move “${called(b)}” to Trash? Everyone will lose access until you restore it.`)) return;
    const done = await this.#trashAction(b, 'move');
    if (done) this.on.toast('Moved to Trash.', 'Undo', () => this.#restore(b));
  }

  async #restore(b) {
    if (await this.#trashAction(b, 'restore')) {
      if (this.shelf.about(b.id)?.waiting) this.on.deliver(b.id);
      this.on.toast('Restored to your library.');
    }
  }

  #confirm(b) {
    const box = $('purge');
    $('purge-title').textContent = `Delete “${called(b)}” forever?`;
    box.returnValue = '';
    box.onclose = async () => {
      if (box.returnValue !== 'delete') return;
      if (await this.#trashAction(b, 'purge')) this.on.toast('Deleted forever.');
    };
    box.showModal();
  }

  async #trashAction(b, action) {
    const { id } = b, current = this.shelf.about(id);
    if (this.#pending.has(id) || !current) return false;
    if (action === 'move' && current.waiting && (current.online || current.made || navigator.onLine)) {
      this.on.toast('Let this board finish saving, then try again.');
      return false;
    }
    if (action === 'purge' && (!b.trashed || current.trashed !== b.trashed)) {
      this.on.toast('This board has changed. Check Trash and try again.');
      return false;
    }
    this.#pending.add(id);
    try {
      if (current.online || current.made) {
        if (!this.#trashReady) await this.pull();
        if (!this.#trashReady) {
          this.on.toast('Trash needs a database update.');
          return false;
        }
        this.#stamp++;
        if (action === 'purge') await ask('board_purge', { board: id, trashed_at: b.trashed });
        else await ask('board_delete', { board: id, undo: action === 'restore' });
      }
      this.#stamp++;
      if (action === 'purge') {
        this.#pictures.delete(id);
        await this.shelf.drop(id);
      } else {
        await this.shelf.write(id, { trashed: action === 'move' ? new Date().toISOString() : null });
      }
      if (this.shown) await this.draw();
      if (current.online || current.made) await this.pull().catch(() => {});
      return true;
    } catch (e) {
      this.#stamp++;
      this.on.toast(e.status ? 'That board may have changed. Check Trash and try again.' : 'Connect to the internet, then try again.');
      await this.pull().catch(() => {});
      return false;
    } finally {
      this.#pending.delete(id);
    }
  }

  async #leave(b) {
    if (!confirm(`Leave “${called(b)}”? To come back, you’ll have to ask the owner again.`)) return;
    await this.#change(() => this.shelf.write(b.id, { out: true }), 'board_remove', { board: b.id });
  }

  /** Let someone in, or not. */
  answer(w, yes) {
    return this.#change(() => (this.wanting = this.wanting.filter((o) => o.board !== w.board || o.person !== w.person)), 'board_answer', { board: w.board, person: w.person, yes });
  }

  /** Ask to join. Returns what the database says; see board_ask. */
  async join(code) {
    const r = await ask('board_ask', { code });
    if (r.state === 'waiting' && !this.asked.includes(code)) {
      this.#stamp++;
      this.asked = [...this.asked, code];
      this.#keep();
      await this.draw();
    }
    if (r.state === 'in') await this.pull().catch(() => {});
    return r;
  }

  /* ----- dragging a card into a folder ----- */

  #lift = null; // { card, x, y, pointer, up, timer, ghost, over }

  #listen() {
    const list = $('list'), home = $('home');
    const put = () => {
      const l = this.#lift;
      if (!l) return;
      clearTimeout(l.timer);
      l.ghost?.remove();
      l.over?.classList.remove('over');
      l.card.classList.remove('lifted');
      home.classList.remove('dragging');
      this.#lift = null;
    };
    const up = () => {
      const l = this.#lift, { left, top, width } = l.card.getBoundingClientRect();
      l.up = true;
      l.ghost = l.card.cloneNode(true);
      l.ghost.id = 'ghost';
      l.ghost.style.width = `${width}px`;
      l.dx = left - l.x;
      l.dy = top - l.y;
      document.body.append(l.ghost);
      l.card.classList.add('lifted');
      home.classList.add('dragging');
      follow(l.x, l.y);
    };
    const follow = (x, y) => {
      const l = this.#lift;
      l.ghost.style.transform = `translate(${x + l.dx}px, ${y + l.dy}px) scale(0.72)`;
      l.ghost.style.transformOrigin = `${-l.dx}px ${-l.dy}px`;
      const not = l.card.dataset.kind === 'folder' ? this.#under(l.card.dataset.id) : new Set();
      const over = document.elementFromPoint(x, y)?.closest?.('[data-drop]');
      const next = over && !not.has(over.dataset.drop) ? over : null;
      if (next !== l.over) {
        l.over?.classList.remove('over');
        next?.classList.add('over');
        l.over = next;
      }
      const edge = 70;
      if (y < edge + 50) home.scrollTop -= 10;
      else if (y > innerHeight - edge) home.scrollTop += 10;
    };
    list.addEventListener('pointerdown', (e) => {
      const card = e.target.closest('article');
      if (!card || e.button || e.target.closest('.more') || !e.isPrimary) return;
      put();
      this.#lift = { card, x: e.clientX, y: e.clientY, pointer: e.pointerId, up: false };
      if (e.pointerType !== 'mouse') this.#lift.timer = setTimeout(up, HOLD);
    });
    addEventListener('pointermove', (e) => {
      const l = this.#lift;
      if (l?.pointer !== e.pointerId) return;
      if (l.up) return follow(e.clientX, e.clientY);
      const far = Math.hypot(e.clientX - l.x, e.clientY - l.y);
      if (e.pointerType === 'mouse') {
        if (far > 6) up();
      } else if (far > 10) put(); // they are scrolling
    });
    addEventListener('pointerup', (e) => {
      const l = this.#lift;
      if (l?.pointer !== e.pointerId) return;
      put();
      if (!l.up) return;
      // Letting go is not a click on the card.
      const no = (c) => (c.stopPropagation(), c.preventDefault());
      addEventListener('click', no, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', no, { capture: true }), 50);
      if (l.over) this.file(l.card.dataset.kind, l.card.dataset.id, l.over.dataset.drop || null);
      else this.draw(true);
    });
    addEventListener('pointercancel', put);
    list.addEventListener('dragstart', (e) => e.preventDefault());
    list.addEventListener('contextmenu', (e) => e.target.closest('article') && e.preventDefault());
    list.addEventListener('touchmove', (e) => this.#lift?.up && e.preventDefault(), { passive: false });
  }
}

/* ----- small windows ----- */

/** A short list of things to do, by the button that was pressed. */
export function menu(button, items) {
  const box = $('choices');
  box.replaceChildren(...items.map(([name, act, danger, note]) => {
    const b = make('button', { onclick: () => (box.hidePopover(), act()) }, make('span', { textContent: name }));
    if (note) b.append(make('small', { textContent: note }));
    b.classList.toggle('danger', !!danger);
    return b;
  }));
  box.showPopover();
  const r = button.getBoundingClientRect(), { offsetWidth: w, offsetHeight: h } = box;
  const top = r.bottom + 6 + h > innerHeight - 10 ? Math.max(10, r.top - h - 6) : r.bottom + 6;
  box.style.left = `${Math.max(10, Math.min(innerWidth - w - 10, r.width > w || r.right - w < 10 ? r.left : r.right - w))}px`;
  box.style.top = `${top}px`;
}

/** Ask for a name. Null if they think better of it. */
function askName(title, was, yes) {
  const box = $('namer'), input = box.querySelector('input');
  box.querySelector('h2').textContent = title;
  box.querySelector('.main').textContent = yes;
  input.value = was;
  box.showModal();
  input.focus();
  input.select();
  return new Promise((ok) => {
    // Read on submitting: "close" comes later, when the box may have been opened again.
    box.querySelector('form').onsubmit = () => ok(input.value.trim().slice(0, 80) || null);
    box.onclose = () => box.open || ok(null);
  });
}
