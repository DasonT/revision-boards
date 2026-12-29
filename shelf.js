// One person's boards as kept on this device: every stroke, and a little about each
// board. This copy opens at once, and is what you write on when there is no signal.

export const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => (b % 36).toString(36)).join('');

export const newBoardId = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

export const isBoardId = (id) => /^[\w-]{22}$/.test(id);

/** The code of a shared board: six letters, none of them a vowel. */
export const isCode = (code) => /^[BCDFGHJKLMNPQRSTVWXYZ]{6}$/.test(code);

export class Shelf {
  #disk = null;
  #stuck = false; // a save has been going for far too long
  #boards = new Map(); // id -> { id, kind, name, paper, code, role, folder, people, n: strokes, changed, view, online, and what live.js needs }

  /** Everyone who signs in here has a shelf of their own. */
  constructor(person) {
    this.name = `boards-${person}`;
    this.ready = this.#open();
  }

  async #open() {
    const soon = (p) => Promise.race([p, new Promise((_, no) => setTimeout(no, 3000))]);
    try {
      this.#disk = await soon(openDisk(this.name));
      await soon(this.look());
      navigator.storage?.persist?.().catch(() => {}); // please do not clear this to save space
    } catch {
      this.#disk = null;
    }
  }

  /** Is anything being kept? Some browsers block storage. */
  get works() {
    return !!this.#disk && !this.#stuck;
  }

  /** Read the boards again; another tab may have changed them. */
  async look() {
    const before = new Map(this.#boards);
    for (const b of await this.#get('boards', (s) => s.getAll(), [])) {
      if (this.#boards.get(b.id) === before.get(b.id)) this.#boards.set(b.id, b); // not written to meanwhile
    }
  }

  about(id) {
    return this.#boards.get(id);
  }

  /** The board with this code, if it has been open here before. */
  find(code) {
    return [...this.#boards.values()].find((b) => !b.trashed && b.code === code)?.id;
  }

  /** The boards worth showing, latest first. */
  list() {
    return [...this.#boards.values()].filter((b) => !b.out && !b.trashed && (b.n || b.name || b.code)).sort((a, b) => (b.changed ?? 0) - (a.changed ?? 0));
  }

  trash() {
    return [...this.#boards.values()].filter((b) => b.trashed).sort((a, b) => Date.parse(b.trashed) - Date.parse(a.trashed));
  }

  /** Boards with changes that never got online. */
  waiting() {
    return [...this.#boards.values()].filter((b) => b.waiting).map((b) => b.id);
  }

  /** Take over what the database says is ours. `before`: the boards that were online
   *  when it was asked. */
  merge(theirs, before) {
    const ours = new Set(theirs.map((b) => b.id));
    for (const { id, n, changed, name, paper, ...rest } of theirs) {
      const b = this.about(id) ?? {}, said = b.unsaid ?? {};
      const next = { trashed: null, ...rest, online: true, out: false, n: Math.max(n, b.waiting ? b.n ?? 0 : 0), changed: Math.max(changed, b.waiting ? b.changed ?? 0 : 0), name: said.name ?? name, paper: said.paper ?? paper };
      delete next.pv;
      if (Object.keys(next).some((key) => (next[key] ?? null) !== (b[key] ?? null))) this.write(id, next);
    }
    for (const id of before) {
      if (ours.has(id) || !this.about(id)) continue;
      // Not ours any more. If it holds ink that never got online, it may yet come back.
      if (this.about(id).waiting && !this.about(id).trashed) this.write(id, { out: true });
      else this.drop(id);
    }
  }

  get online() {
    return [...this.#boards.values()].filter((b) => b.online || b.made).map((b) => b.id);
  }

  /** Forget a board. */
  drop(id) {
    this.#boards.delete(id);
    return this.#put(['boards', 'ink', 'previews'], (boards, ink, previews) => {
      boards.delete(id);
      ink.delete(IDBKeyRange.bound([id], [id, []]));
      previews.delete(id);
    });
  }

  /** Forget everything, when they sign out. */
  burn() {
    this.#disk?.close();
    this.#disk = null;
    this.#boards.clear();
    return new Promise((ok) => {
      const r = indexedDB.deleteDatabase(this.name);
      r.onsuccess = r.onerror = r.onblocked = ok;
      setTimeout(ok, 3000);
    });
  }

  ink(id, fallback = []) {
    return this.#get('ink', (s) => s.getAll(IDBKeyRange.bound([id], [id, []])), fallback);
  }

  /** Strokes as { id, d, u }: d is the stroke, or null once rubbed out, and u
   *  marks a change that is not online yet. With neither, it is finished with. */
  write(id, about, rows = []) {
    const b = { ...this.#boards.get(id), id, ...about };
    this.#boards.set(id, b);
    return this.#put(['boards', 'ink'], (boards, ink) => {
      boards.put(b);
      for (const r of rows) r.d || r.u ? ink.put({ b: id, ...r }) : ink.delete([id, r.id]);
    });
  }

  async preview(id) {
    return this.#get('previews', (s) => s.get(id), null);
  }

  /** `pv` is which picture it is online, or null if it has not been sent. */
  setPreview(id, src, pv = null) {
    return this.#put(['previews'], (previews) => previews.put({ id, src, pv }));
  }

  async #get(name, read, otherwise) {
    try {
      return await done(read(this.#disk.transaction(name).objectStore(name)));
    } catch {
      return otherwise; // no storage here
    }
  }

  #put(names, act) {
    if (!this.#disk) return Promise.resolve();
    return new Promise((ok) => {
      const late = setTimeout(() => (this.#stuck = true), 8000);
      const end = () => {
        clearTimeout(late);
        this.#stuck = false;
        ok();
      };
      const fail = () => {
        this.#disk = null; // full, or taken away
        end();
      };
      try {
        const tx = this.#disk.transaction(names, 'readwrite');
        tx.oncomplete = end;
        tx.onabort = fail;
        act(...names.map((n) => tx.objectStore(n)));
        // Finish without us. Safari freezes a page you leave, in case you come back,
        // and one frozen half-way through a save holds up every later one.
        tx.commit?.();
      } catch {
        fail();
      }
    });
  }
}

/* ----- IndexedDB, wrapped just enough ----- */

const done = (r) => new Promise((ok, no) => {
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});

function open(name, create) {
  const r = indexedDB.open(name, 1);
  r.onupgradeneeded = () => create(r.result);
  return done(r);
}

const openDisk = (name) => open(name, (d) => {
  d.createObjectStore('boards', { keyPath: 'id' });
  d.createObjectStore('ink', { keyPath: ['b', 'id'] });
  d.createObjectStore('previews', { keyPath: 'id' });
});
