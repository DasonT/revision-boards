// One board, shared by everyone the owner has let in.
//
// Ink is kept on this device the moment the pen lifts, then sent to the
// database, which numbers every change. Each device knows up to which number it
// has everything, so after any gap (a closed iPad, no signal) it asks for what
// came after that. Once a change is stored it is also passed straight to
// everyone who has the board open, which is what makes it live.

import { ask, pass } from './account.js';
import { cloud } from './cloud.js';
import { ORDER_ID } from './notebook.js';
import { newId } from './shelf.js';

const ALONE = 2000; // ms between saves while nobody else is here
const TOGETHER = 100; // and at best while somebody is
const UNSURE = 500; // and when we cannot tell
const GLIMPSE = 60; // ms between looks at a stroke that is still being written, at best
const CHECK = 30000; // ms between asking whether anything was missed
const CHECK_SHARED = 10000; // and while someone else is here
const BATCH = 800; // strokes in one save
const BATCH_SIZE = 400000; // and roughly how much ink
const PASS_ON = 150000; // more than this is fetched rather than passed on

const quiet = { strokes() {}, settings() {}, status() {}, writing() {}, moving() {}, lost() {} };

export class Live {
  static #open = new Map(); // board id -> which of these was made for it last

  #ink = new Map(); // stroke id -> packed stroke
  #unsent = new Map(); // stroke id -> which local edit it was, until that is online
  #edits = 0;
  #fresh = new Set(); // strokes that have never been sent
  #gone = new Set(); // strokes that were rubbed out while we were here; undo may bring them back
  #settings = {}; // { name, paper, kind }
  #unsaid = null; // settings that are not online yet

  #v = 0; // every change up to this one is here
  #made = null; // which life of the board that number belongs to
  #ahead = new Set(); // later changes that reached us before the ones in between
  #heard = new Map(); // and the strokes they touched: id -> change
  #list = null; // while the whole board is being fetched: { ids, at, forgot }

  #opened = false;
  #loading = null; // until what is kept here has been read
  #kept = true; // as far as we know, this device is keeping it all
  #whole = false; // is this all of the board, as far as we can tell?
  #busy = false;
  #again = false;
  #timer = 0;
  #due = 0;
  #asked = -Infinity;
  #doubted = -Infinity;
  #fails = 0;
  #state = 'waiting'; // waiting | on | off | full
  #line = null;
  #room = null; // where its live strokes are passed around; none until it is online
  #lost = false; // it is not ours any more
  #untold = null; // a change the others have yet to hear about
  #here = 1; // people with this board open
  #writers = new Map(); // and who of the others has just changed something: person -> when
  #news = -Infinity; // when the database last had something new for us
  #hidden = 0; // since when nobody has been looking at this page
  #shown = { id: null, next: 0 }; // the stroke others are watching being written, and when to send more
  #watched = new Set(); // strokes they have seen some of, but that are not online yet
  #instead = new Map(); // stroke that is not online yet -> the ones it takes the place of
  #me = newId();
  #end = new AbortController();

  /** on = { strokes(added, removedIds), settings(value), status(text, detail, opening), writing(id, stroke, insteadOf), moving(who, ids, x, y, f), lost() }
   *  `settings` starts a new board. */
  constructor(id, shelf, on, settings) {
    this.id = id;
    this.shelf = shelf;
    this.on = on;
    Live.#open.set(id, this.#me);
    if (!settings) return;
    this.#unsaid = this.#settings = settings;
    this.#whole = true;
  }

  /** Send what is still waiting on a board that is not open. */
  static async deliver(id, shelf) {
    if (shelf.about(id)?.trashed) return;
    const board = new Live(id, shelf, quiet);
    await board.#load();
    board.close();
  }

  /* ----- called by the app ----- */

  async open() {
    await (this.#loading = this.#load());
    const { signal } = this.#end;
    if (signal.aborted) return void this.#sync();
    this.#say();
    document.addEventListener('visibilitychange', () => this.#look(), { signal });
    addEventListener('pageshow', (e) => e.persisted && this.#look(), { signal });
    addEventListener('pagehide', () => {
      this.#sync();
      this.#hangUp();
    }, { signal });
    addEventListener('online', () => this.#look(true), { signal });
    addEventListener('offline', () => this.#fail(), { signal });
    const check = setInterval(() => this.#check(), 4000);
    signal.addEventListener('abort', () => clearInterval(check));
    this.#look();
  }

  get online() {
    return this.#state === 'on';
  }

  /** What the others know this visit by. */
  get me() {
    return this.#me;
  }

  has(id) {
    return this.#ink.has(id);
  }

  get canArrange() {
    return this.#opened && this.#whole && !this.#list && !this.#lost;
  }

  /** Strokes were added (as [id, packed]) or removed (as ids). `shown`: the others
   *  have watched it happen. */
  change(added, removed, shown) {
    const gone = removed.filter((id) => this.#ink.delete(id)), dropped = [];
    const swap = added.length === 1 && added[0][0] !== ORDER_ID && removed.length === 1, was = swap ? this.#chain(...removed) : [];
    const watched = swap && this.#watched.has(removed[0]);
    // Side by side, so that when many are moved and it takes more than one save, none
    // of those takes strokes away without bringing them back.
    for (let i = 0; i < Math.max(gone.length, added.length); i++) {
      if (i < gone.length) {
        const id = gone[i];
        this.#instead.delete(id);
        if (this.#fresh.delete(id)) {
          this.#unsent.delete(id); // nobody ever had it
          dropped.push(id);
        } else {
          this.#gone.add(id);
          this.#unsent.set(id, ++this.#edits);
        }
      }
      if (i < added.length) {
        const [id, d] = added[i];
        if (!this.#ink.has(id) && !this.#gone.has(id)) this.#fresh.add(id);
        this.#ink.set(id, d);
        this.#unsent.set(id, ++this.#edits);
      }
    }
    const ids = [...gone, ...added.map(([id]) => id)];
    if (!ids.length) return;
    if (was.length && this.#here > 1) this.#instead.set(added[0][0], was);
    this.#keep(ids, true);
    this.#soon();
    // Its turn to be saved may be a moment away, but the others can see it now.
    const now = performance.now(), wait = this.#busy || this.#due - now > 20;
    if (watched || (!shown && added.length === 1 && wait && (this.#cost() < 5 || now >= this.#shown.next))) {
      this.#glimpse(...added[0], was);
    }
    for (const id of dropped) this.dropped(id);
  }

  setSettings(value) {
    this.#settings = { ...this.#settings, ...value };
    this.#unsaid = { ...this.#unsaid, ...value };
    this.#keep([], !!value.name);
    this.#soon();
  }

  /** The code that leads others here. The database makes it up the first time. */
  async share() {
    let { code } = this.shelf.about(this.id) ?? {};
    if (code) return code;
    code = await this.#mint();
    this.shelf.write(this.id, { changed: Date.now(), ...this.shelf.about(this.id), code });
    this.#sync(); // a blank board now has paper to share as well
    return code;
  }

  /** A board that is still blank has to be online before it can have a code. */
  async #mint() {
    if (!this.#made) await ask('board_sync', { board: this.id, settings: this.#settings });
    return ask('board_share', { board: this.id });
  }

  /** The stroke under the pen, for the others to watch, and what it will take the
   *  place of. `pack` is only called when it is time to send. Was it sent? */
  writing(id, pack, was) {
    const now = performance.now();
    if (this.#shown.id !== id) this.#shown = { id, next: Math.max(now + 50, this.#shown.next) };
    return now >= this.#shown.next && this.#glimpse(id, pack, was ? this.#chain(was) : []);
  }

  /** Strokes on the move, for the others to watch: how far they are from their place.
   *  With `last` they should not miss it. With no ids, they were let go of again. Was
   *  it sent? */
  moving(ids, x, y, f, last) {
    const now = performance.now(), cost = this.#cost();
    if (this.#here < 2 || !this.#line?.ready || (!last && (cost > 30 || now < this.#shown.next))) return false;
    if (ids.length > 5000) return false; // too long a message; they will see where it ends up
    this.#line.send('move', { ids, x, y, f, by: this.#me });
    this.#shown.next = now + Math.max(GLIMPSE, 17 * cost, ids.length / 2);
    return true;
  }

  /** Others may not have heard yet that this stroke took the place of another. */
  #chain(id) {
    return [...new Set([id, ...(this.#instead.get(id) ?? [])])];
  }

  #glimpse(id, d, was) {
    const cost = this.#cost();
    if (this.#here < 2 || cost > 30 || !this.#line?.ready) return false;
    if (typeof d === 'function') d = d();
    if (id === ORDER_ID || d[0] === 3) return false; // pictures arrive with the save, never as a live pen stroke
    this.#line.send('ink', { id, d, was: was.filter((w) => w !== id), by: this.#me });
    for (const w of was) this.#watched.delete(w); // they are looking at this one now
    this.#shown = { id, next: performance.now() + Math.max(GLIMPSE, 17 * cost, d[5].length / 20) };
    this.#watched.add(id);
    return true;
  }

  /** That stroke came to nothing. */
  dropped(id) {
    if (this.#watched.delete(id)) this.#line?.send('ink', { id, by: this.#me });
  }

  /** What a message costs. Everyone here gets a copy, and there is a limit to how
   *  many can be passed around in a second, shared by whoever is writing. */
  #cost() {
    const now = performance.now();
    for (const [who, at] of this.#writers) if (now - at > 3000) this.#writers.delete(who);
    return this.#here * (1 + this.#writers.size);
  }

  /** Leave this board. Whatever is not online yet still goes up, quietly. The
   *  promise is for when all of it is kept on this device. */
  close() {
    this.on = quiet;
    this.#end.abort();
    this.#sync();
    return this.#loading;
  }

  /* ----- on this device ----- */

  async #load() {
    await this.shelf.ready;
    await this.shelf.look();
    const about = this.shelf.about(this.id);
    const rows = await this.shelf.ink(this.id);
    const early = [...this.#unsent.keys()]; // written before this copy was read
    if (about) {
      this.#v = about.v ?? 0;
      this.#made = about.made ?? null;
      this.#whole ||= this.#v > 0;
      this.#unsaid ??= about.unsaid ?? null;
      this.#settings = { name: about.name, paper: about.paper, kind: about.kind, ...this.#unsaid };
      this.on.settings(this.#settings);
    }
    const added = [];
    for (const { id, d, u } of rows) {
      if (this.#unsent.has(id)) continue;
      if (d) {
        this.#ink.set(id, d);
        added.push([id, d]);
      }
      if (u) this.#unsent.set(id, ++this.#edits);
      if (u === 2) this.#gone.add(id);
    }
    this.#opened = true;
    if (added.length) this.on.strokes(added, []);
    if (early.length || (this.#unsaid && !about)) this.#keep(early, early.length > 0);
  }

  /** Keep these strokes, as they now stand, on this device. */
  #keep(ids, touched) {
    // Once a board is opened again, what is left of its last visit knows less.
    if (!this.#opened || this.#lost || Live.#open.get(this.id) !== this.#me) return;
    const { name, paper, kind } = this.#settings;
    this.shelf.write(this.id, {
      name, paper, kind,
      unsaid: this.#unsaid,
      waiting: !!(this.#unsent.size || this.#unsaid?.name),
      n: this.#ink.size,
      v: this.#v,
      made: this.#made,
      ...(touched && { changed: Date.now() }),
    }, ids.map((id) => ({
      id,
      d: this.#ink.get(id) ?? null,
      u: !this.#unsent.has(id) ? 0 : this.#gone.has(id) ? 2 : 1,
    })));
    if (this.shelf.works === this.#kept) return;
    this.#kept = this.shelf.works;
    this.#say();
  }

  /* ----- when to talk to the database ----- */

  /** Someone is looking at this page, or has stopped. */
  #look(reconnect) {
    if (document.hidden) {
      this.#hidden ||= Date.now();
      this.#sync(); // the page may be closed next
      return;
    }
    // After a while in the background the connection is often dead without knowing it.
    if (reconnect || (this.#hidden && Date.now() - this.#hidden > 10000)) this.#hangUp();
    this.#hidden = 0;
    this.#fails = 0;
    this.#dial();
    this.#sync();
  }

  /** Join the others, once we know where they are. */
  #dial() {
    if (!this.#room || this.#line || document.hidden || this.#end.signal.aborted) return;
    this.#line = new Line(`${this.id}:${this.#room}`, this.#me, {
      joined: () => {
        if (this.#untold) this.#tell(this.#untold);
        this.#sync();
      },
      here: (n) => this.#company(n),
      put: (m) => this.#hear(m),
      ink: (m) => this.#watch(m),
      move: (m) => this.#follow(m),
    });
  }

  #hangUp() {
    this.#line?.close();
    this.#line = null;
    this.#company(1);
  }

  /** Every few seconds: is it time to ask whether anything was missed? */
  #check() {
    if (document.hidden) {
      if (this.#line && Date.now() - this.#hidden > 30000) this.#hangUp();
      return;
    }
    const wait = !this.#room ? CHECK : !this.#line?.ready ? 3500 : this.#here > 1 ? CHECK_SHARED : CHECK;
    if (!this.#timer && performance.now() - this.#asked > wait) this.#sync();
  }

  #company(n) {
    if (n === this.#here) return;
    const more = n > this.#here;
    this.#here = n;
    if (n < 2) this.#writers.clear();
    this.#say();
    if (more && this.#timer) this.#sync(); // do not keep them waiting
  }

  /** Save shortly: a few strokes at a time while you are alone, almost at once
   *  if someone is watching. */
  #soon() {
    if (this.#fails) this.#plan(Math.min(60000, 1000 * 2 ** this.#fails));
    else if (!this.#line?.ready) this.#plan(UNSURE);
    else if (this.#here < 2) this.#plan(ALONE);
    else this.#plan(Math.max(0, this.#asked + Math.min(3000, Math.max(TOGETHER, 25 * this.#cost())) - performance.now()));
  }

  #plan(wait) {
    if (this.#lost || !this.#opened) return;
    const due = performance.now() + wait;
    if (this.#timer && this.#due <= due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => this.#sync(), wait);
  }

  /* ----- keeping every copy the same ----- */

  /** Send what changed here, and fetch what changed elsewhere. */
  async #sync() {
    if (this.#lost || !this.#opened) return;
    clearTimeout(this.#timer);
    this.#timer = 0;
    if (this.#busy) return void (this.#again = true);
    if (this.#end.signal.aborted && !this.#unsent.size && !this.#unsaid?.name) return this.#hangUp();
    this.#busy = true;
    this.#again = false;
    this.#asked = performance.now();

    const sending = new Map(), adds = [], dels = [];
    let size = 0;
    for (const [id, edit] of this.#unsent) {
      const d = this.#ink.get(id);
      size += d ? d[5].length + 60 : 20;
      if (sending.size && (size > BATCH_SIZE || sending.size === BATCH)) break;
      sending.set(id, edit);
      this.#fresh.delete(id);
      if (!d) dels.push(id);
      else adds.push(this.#gone.has(id) ? [id, d, 1] : [id, d]);
    }
    // Choosing paper is no reason to put a blank board online, unless it is shared.
    const wanted = this.#ink.size || this.#made || this.#unsaid?.name || this.shelf.about(this.id)?.code;
    const settings = wanted ? this.#unsaid : null;
    const since = this.#list?.at ?? this.#v;

    let r = null, why = 0;
    try {
      r = await ask('board_sync', {
        board: this.id,
        since,
        made: this.#made,
        ...(this.#list && { forgot: this.#list.forgot }),
        ...(adds.length && { adds }),
        ...(dels.length && { dels }),
        ...(settings && { settings }),
      });
    } catch (e) {
      why = e.status;
    }
    this.#busy = false;
    if (!r) return this.#fail(why);
    this.#fails = 0;
    this.#state = 'on';
    if (r.room && r.room !== this.#room) {
      this.#hangUp(); // someone has gone, and the others have moved
      this.#room = r.room;
      if (this.#opened) this.#dial();
    }
    this.#take(r, since, sending, [...adds, ...dels.map((id) => [id, null])], settings);
    if (sending.size || settings) {
      for (const id of sending.keys()) for (const note of [this.#watched, this.#instead]) note.delete(id);
      const kept = adds.filter(([id]) => !r.refused.includes(id));
      this.#tell({ v: r.now, made: r.made, ...(size < PASS_ON && { adds: kept, dels, settings }) });
    }
    if (!this.#list) this.#whole = true;
    this.#count(r);
    this.#say();
    if (this.#list || this.#again || (this.#unsent.size && sending.size) || this.#end.signal.aborted) this.#sync();
    else if (this.#ahead.size) this.#plan(200);
    else if (this.#unsent.size || (this.#unsaid && settings)) this.#soon();
    // Some networks block live connections. Then keep asking while others write.
    else if (!this.#line?.ready && performance.now() - this.#news < 60000 && !document.hidden) this.#plan(2 * UNSURE);
  }

  #fail(why) {
    if (why === 403) {
      // The owner took us off, or deleted it.
      this.#lost = true;
      this.#hangUp();
      this.shelf.drop(this.id);
      return this.on.lost();
    }
    if (this.#end.signal.aborted) return this.#hangUp(); // it is kept here, and goes up another time
    this.#fails++;
    this.#state = why === 507 ? 'full' : 'off';
    this.#whole = true; // as much as we can have for now
    this.#say();
    this.#soon();
  }

  /** Pass a stored change on to everyone else, now or as soon as we are connected. */
  #tell(change) {
    if (this.#line?.ready) {
      this.#line.send('put', { ...change, by: this.#me });
      this.#untold = null;
    } else this.#untold = { v: change.v, made: change.made };
  }

  /** The database's answer: what we sent is safe, and here is what we missed. */
  #take(r, since, sending, sent, said) {
    const ids = [];
    for (const [id, edit] of sending) {
      if (this.#unsent.get(id) !== edit) continue; // changed again meanwhile; goes next time
      this.#unsent.delete(id);
      if (this.#ink.has(id)) this.#gone.delete(id);
      ids.push(id);
    }
    if (said && this.#unsaid === said) this.#unsaid = null;

    if (r.made !== this.#made || r.now < since) {
      // Not the board we knew: the copy online was lost. Put ours back.
      if (this.#made !== null) {
        for (const id of this.#ink.keys()) {
          if (sending.has(id) || this.#unsent.has(id)) continue;
          this.#unsent.set(id, ++this.#edits);
          ids.push(id);
        }
        this.#unsaid ??= this.#settings;
      }
      this.#made = r.made;
      this.#v = 0;
      this.#ahead.clear();
      this.#heard.clear();
    }

    if (r.s.length) this.#news = performance.now();
    if (r.all) this.#list = { ids: new Set() };
    const list = this.#list, news = [];
    for (const [id, v, d] of r.s) {
      if (d) list?.ids.add(id);
      else list?.ids.delete(id);
      if (v > this.#v && !(this.#heard.get(id) > v)) news.push([id, d]);
    }
    if (list && r.v < r.now) Object.assign(list, { at: r.v, forgot: r.forgot }); // there is more to come
    else {
      if (list) {
        // That was the whole board, so anything else here was rubbed out while
        // we were away, unless it is newer than that.
        for (const id of this.#ink.keys()) {
          if (list.ids.has(id) || sending.has(id) || this.#unsent.has(id) || this.#heard.get(id) > r.v) continue;
          news.push([id, null]);
        }
        this.#list = null;
      }
      this.#upTo(r.v);
      if (r.v < r.now) this.#again = true;
    }
    // Ours came after all of that, so it stands as it was sent. Except strokes the
    // database would not take back, because someone had rubbed them out.
    for (const [id, d] of sent) {
      if (!(this.#heard.get(id) > r.now)) news.push([id, r.refused.includes(id) ? null : d]);
    }
    this.#merge(news, ids, r.settings);
  }

  /** With nothing on its way either there or here, both must have the same
   *  number of strokes. If not, something went wrong, so fetch it all again. */
  #count(r) {
    if (r.n === this.#ink.size || r.now !== this.#v || this.#list || this.#unsent.size || this.#ahead.size) return;
    if (performance.now() - this.#doubted < 60000) return;
    this.#doubted = performance.now();
    this.#v = 0;
    this.#again = true;
  }

  /** Someone's change, passed on as soon as it was stored. */
  #hear(m) {
    if (typeof m?.by === 'string') this.#writers.set(m.by, performance.now());
    if (m?.made !== this.#made || !Array.isArray(m.adds) || !Array.isArray(m.dels)) return void this.#sync();
    if (m.v <= this.#v) return;
    const next = !this.#list && m.v === this.#v + 1;
    const news = [...m.adds, ...m.dels.map((id) => [id, null])].filter(([id]) => !(this.#heard.get(id) > m.v));
    if (next) this.#upTo(m.v);
    // Something in between has not arrived yet. If this touches what we are
    // changing too, only the database can say whose came last.
    else if (m.settings || news.some(([id]) => this.#unsent.has(id))) return void this.#sync();
    else {
      this.#ahead.add(m.v);
      for (const [id] of news) this.#heard.set(id, m.v);
      this.#plan(200);
    }
    this.#merge(news, [], m.settings);
  }

  /** Everything up to change v is here, and perhaps the next few as well. */
  #upTo(v) {
    this.#v = Math.max(this.#v, v);
    if (!this.#ahead.size) return;
    while (this.#ahead.delete(this.#v + 1)) this.#v++;
    for (const a of this.#ahead) if (a <= this.#v) this.#ahead.delete(a);
    for (const [id, a] of this.#heard) if (a <= this.#v) this.#heard.delete(id);
    if (this.#ahead.size || this.#unsent.size || this.#unsaid) return;
    clearTimeout(this.#timer); // no need to ask after all
    this.#timer = 0;
  }

  /** Other people's changes. Where something was changed here too and is not
   *  online yet, ours stands: it will be the later one. Except for new strokes:
   *  someone can only have rubbed one out if it did get online, and the answer
   *  that would have told us so was lost. */
  #merge(news, ids, settings) {
    const added = [], removed = [];
    for (const [id, d] of news) {
      const here = this.#ink.has(id);
      // Unlike ink, the order is updated in place. A pending local order
      // must survive the acknowledgement of an earlier drag.
      if (id === ORDER_ID && this.#unsent.has(id)) continue;
      if (this.#unsent.has(id)) {
        if (here !== !!d && (!here || this.#gone.has(id))) continue;
        this.#unsent.delete(id);
      }
      if (d && (!here || (id === ORDER_ID && this.#ink.get(id)[5] !== d[5]))) {
        this.#ink.set(id, d);
        this.#gone.delete(id);
        added.push([id, d]);
      } else if (!d && here) {
        this.#ink.delete(id);
        this.#gone.add(id);
        removed.push(id);
      }
      ids.push(id);
    }
    if (settings && !this.#unsaid) {
      this.#settings = { ...this.#settings, ...settings };
      this.on.settings(this.#settings);
    }
    this.#keep([...new Set(ids)], added.length || removed.length);
    if (added.length || removed.length) this.on.strokes(added, removed);
  }

  /** Someone is part-way through a stroke. */
  #watch(m) {
    if (typeof m?.by === 'string') this.#writers.set(m.by, performance.now());
    if (typeof m?.id !== 'string') return;
    const was = Array.isArray(m.was) ? m.was : [];
    for (const id of was) this.on.writing(id, null);
    if (!this.#ink.has(m.id)) this.on.writing(m.id, m.d ?? null, was);
  }

  /** Someone is moving or resizing strokes. */
  #follow({ by, ids, x, y, f = 1 } = {}) {
    if (typeof by !== 'string' || !Array.isArray(ids) || ![x, y, f].every((v) => typeof v === 'number' && Math.abs(v) < 1e7) || f <= 0) return;
    this.#writers.set(by, performance.now());
    this.on.moving(by, ids, x, y, f);
  }

  /* ----- telling the person ----- */

  #say() {
    const state = this.#state, n = this.#here;
    const text =
      state === 'on' ? [n > 1 ? `Saved, ${n} here` : 'Saved', 'Saved online.']
      : state === 'full' ? ['Board full', 'New ink is only on this device. Start a new board to carry on sharing.']
      : !this.shelf.works ? ['Not saving', 'This browser is blocking storage. Keep the page open, or your work is lost.']
      : navigator.onLine === false ? ['Offline', 'Your ink is safe on this device, and goes online when you are connected again.']
      : ['Saved on this device', state === 'waiting' ? 'Getting the latest version.' : 'The shared copy cannot be reached. It will keep trying.'];
    this.on.status(...text, !this.#whole);
  }
}

/** The live connection: passes messages between everyone with the board open.
 *  It speaks Supabase Realtime: https://supabase.com/docs/guides/realtime/protocol */
class Line {
  ready = false;
  #ws = null;
  #closed = false;
  #pass = null; // the one the service has seen
  #ref = 0;
  #join = '';
  #since = 0;
  #tries = 0;
  #timer = 0;
  #beat = 0;
  #unanswered = false;
  #who = new Map(); // person -> their connections, as the service lists them
  #word = new Map(); // person -> what they just said themselves: { here, until }

  /** on = { joined(), here(people), put(change), ink(stroke), move(strokes) } */
  constructor(room, me, on) {
    this.topic = `realtime:board:${room}`;
    this.me = me;
    this.on = on;
    this.#dial();
  }

  send(event, payload) {
    if (this.ready && this.#ws.readyState === 1) this.#push('broadcast', { type: 'broadcast', event, payload });
  }

  close() {
    this.#closed = true;
    this.#hangUp();
  }

  #hangUp() {
    this.send('bye', { by: this.me });
    clearTimeout(this.#timer);
    clearInterval(this.#beat);
    this.ready = false;
    const ws = this.#ws;
    this.#ws = null;
    ws?.close();
  }

  async #dial() {
    const token = await pass().catch(() => null);
    if (this.#closed) return;
    if (!token) return this.#lost();
    this.#pass = token;
    const ws = new WebSocket(`${cloud.url.replace('http', 'ws')}/realtime/v1/websocket?apikey=${cloud.key}&vsn=1.0.0`);
    this.#ws = ws;
    ws.onopen = () => {
      if (ws !== this.#ws) return;
      this.#join = this.#push('phx_join', {
        config: { broadcast: { ack: false, self: false }, presence: { key: this.me, enabled: true }, private: true },
        access_token: token,
      });
    };
    ws.onmessage = (e) => ws === this.#ws && this.#hear(JSON.parse(e.data));
    ws.onclose = () => ws === this.#ws && this.#lost();
    this.#unanswered = false;
    this.#beat = setInterval(() => {
      if (this.#unanswered) return this.#lost();
      this.#unanswered = true;
      if (ws.readyState === 1) this.#push('heartbeat', {}, 'phoenix');
      this.#renew();
    }, 20000);
  }

  /** A pass lasts an hour. The service hangs up on one that has run out. */
  async #renew() {
    const token = await pass().catch(() => null);
    if (!token || token === this.#pass || !this.ready) return;
    this.#pass = token;
    this.#push('access_token', { access_token: token });
  }

  #push(event, payload, topic = this.topic) {
    const ref = String(++this.#ref);
    this.#ws.send(JSON.stringify({ topic, event, payload, ref, join_ref: event === 'phx_join' ? ref : this.#join }));
    return ref;
  }

  #hear({ topic, event, payload, ref }) {
    if (topic === 'phoenix') this.#unanswered = false;
    else if (event === 'phx_reply') {
      if (ref !== this.#join) return;
      if (payload.status !== 'ok') return this.#lost();
      this.ready = true;
      this.#since = Date.now();
      this.#push('presence', { type: 'presence', event: 'track', payload: {} });
      this.send('hi', { by: this.me });
      this.on.joined();
    } else if (event === 'broadcast') {
      const { event: what, payload: m } = payload;
      if (what === 'put') this.on.put(m);
      else if (what === 'ink') this.on.ink(m);
      else if (what === 'move') this.on.move(m);
      else if (what === 'hi' || what === 'bye') this.#said(m, what === 'hi');
    } else if (event === 'presence_state') {
      this.#who.clear();
      this.#count(payload, {});
    } else if (event === 'presence_diff') this.#count(payload.joins, payload.leaves);
    else if (event === 'phx_error' || event === 'phx_close' || (event === 'system' && payload.status === 'error')) this.#lost();
  }

  /** One person can be here twice for a moment, while they reconnect. */
  #count(joins, leaves) {
    for (const [who, { metas }] of Object.entries(joins)) {
      if (!this.#who.has(who)) this.#who.set(who, new Set());
      for (const m of metas) this.#who.get(who).add(m.phx_ref);
    }
    for (const [who, { metas }] of Object.entries(leaves)) {
      for (const m of metas) this.#who.get(who)?.delete(m.phx_ref);
      if (!this.#who.get(who)?.size) this.#who.delete(who);
    }
    this.#tally();
  }

  /** It takes the service a few seconds to notice who came or left, so people say
   *  so themselves. Their word counts until its list has caught up. */
  #said(m, here) {
    if (typeof m?.by !== 'string') return;
    this.#word.set(m.by, { here, until: Date.now() + 10000 });
    setTimeout(() => this.ready && this.#tally(), 10100);
    // The list a newcomer gets can be missing whoever came just before them.
    if (here && !m.back && Date.now() - this.#since < 5000) this.send('hi', { by: this.me, back: true });
    this.#tally();
  }

  #tally() {
    const people = new Set(this.#who.keys());
    for (const [who, { here, until }] of this.#word) {
      if (Date.now() > until) this.#word.delete(who);
      else if (here) people.add(who);
      else people.delete(who);
    }
    this.on.here(people.add(this.me).size);
  }

  #lost() {
    if (this.ready && Date.now() - this.#since > 10000) this.#tries = 0;
    this.#hangUp();
    this.#who.clear();
    this.#word.clear();
    this.on.here(1);
    this.#timer = setTimeout(() => this.#dial(), [1000, 2000, 5000, 10000, 20000][Math.min(4, this.#tries++)]);
  }
}
