// The board: an endless sheet, or a notebook of A4 pages one below the other. The
// strokes on it, and the part you can see.
//
// Why it stays smooth however much is written: finished ink lives in a hidden
// picture (`base`). While you write, only the small patch around the pen is
// copied from it and redrawn. While you move the board, that picture is slid
// along and only the newly exposed edge is painted. Strokes that are being moved
// are taken out of it, and drawn on top as a small picture of their own.

import { loadImage } from './images.js';
import { extent, makeStroke, shape, spine } from './ink.js';
import { PAGE, PageOrder } from './notebook.js';
import { drawText } from './text.js';

export const SURFACES = {
  white: {
    bg: '#ffffff',
    desk: '#dfe3e6', // around the pages of a notebook
    edge: '#b9c0c5',
    line: '#cfdded',
    dot: '#a6b9cd',
    ink: ['#17191c', '#1b4fd6', '#d2222f', '#0a7f40', '#7a35d0'],
    hl: ['#ffe34d', '#a8ef8b', '#ffb5d2', '#a3dcff'],
    mix: 'multiply',
    strength: 1,
    glow: '#cbdafc', // around what is selected
    over: 'multiply', // how strokes on the move are laid on the rest
  },
  black: {
    bg: '#1c2321',
    desk: '#0d1110',
    edge: '#3a4642',
    line: '#313d39',
    dot: '#52625c',
    ink: ['#f5f2e9', '#8fc6ff', '#ff9d95', '#9ce4a9', '#d5b3ff'],
    hl: ['#ffe34d', '#8fe86a', '#ff8fbe', '#74c8ff'],
    mix: 'source-over',
    strength: 0.3,
    glow: '#37556a',
    over: 'lighten',
  },
};

export const PITCH = { squared: 28, dotted: 28, lined: 36 };

export { PAGE };
const AROUND = 16; // px between a page and the sides of the screen
const OVER = 40; // how far past the edge of the paper ink may go; it is not shown there

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 8;
const HEAVY = 12000; // points; past this a zoom stretches the picture until you stop
const CACHE = 8; // sheets
const PREVIEW = 0.75; // 630 × 891 pixels per sheet while zooming
const GLOW = 5; // px around what is selected

export const ME = Symbol('me'); // as opposed to the others on a shared board

const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const inOrder = (a, b) => a.z - b.z || (a.id < b.id ? -1 : 1);

/** Includes the spare sheet after the last handwritten page. */
export function pageCount(strokes) {
  let foot = -1;
  for (const { box } of strokes) foot = Math.max(foot, (box[1] + box[3]) / 2, box[3] - OVER);
  return Math.max(0, Math.floor(foot / PAGE.step) + 1) + 1;
}

/** The first n points of a stroke, where n can fall between two of them. */
function cut(s, n) {
  const i = Math.floor(n) * 3, P = s.P.slice(0, i);
  for (let a = i; n % 1 && a < i + 3; a++) P.push(s.P[a - 3] + (s.P[a] - s.P[a - 3]) * (n % 1));
  return makeStroke({ ...s, P, live: true });
}

const meet = (a, b) => a[2] > b[0] && a[0] < b[2] && a[3] > b[1] && a[1] < b[3];
const overlap = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const covers = (a, b) => a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];

const layer = () => {
  const canvas = document.createElement('canvas');
  return { canvas, ctx: canvas.getContext('2d', { alpha: false }) };
};

export class Board {
  strokes = [];
  byId = new Map();
  live = null; // the stroke under the pen: { kind, color, w, q, points() }
  others = new Map(); // strokes other people are part-way through: id -> { to, n, at, took, last, shown, done, over }
  hidden = null; // words that are open for typing, so not part of the picture
  marked = new Set(); // ids of the strokes that are selected
  held = new Map(); // strokes on the move: who by -> { strokes, x, y, to, last, until, picture, spot, box }
  paper = 'squared';
  kind = 'board'; // or 'notebook'
  order = new PageOrder();
  pages = 1; // of a notebook; the last is always blank
  head = 0; // px at the top of the screen that the rail and the pens cover
  surface = 'white';
  onview = () => {};
  onmark = () => {};

  // The view: device pixels per unit, and where the screen's corner is.
  k = 1;
  x = 0;
  y = 0;

  #at = { k: 0, x: 0, y: 0 }; // the view `base` was painted for
  #base = layer();
  #spare = layer();
  #stale = true;
  #dirty = [];
  #liveBox = null;
  #left = []; // patches of the screen where something was drawn on top that is gone now
  #points = 0;
  #raf = 0;
  #painted = 0;
  #motion = 0;
  #settle = 0;
  #desk = document.createElement('div');
  #sheets = new Map(); // top of page -> strokes in drawing order, and a picture for zooming

  constructor(canvas) {
    this.canvas = canvas;
    this.#desk.className = 'zooming';
    this.#desk.hidden = true;
    this.#desk.setAttribute('aria-hidden', 'true');
    canvas.after(this.#desk);
    this.screen = canvas.getContext('2d', { alpha: false });
  }

  /* ----- view ----- */

  get zoom() {
    return this.k / this.dpr;
  }

  resize() {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    if (this.dpr) {
      const f = dpr / this.dpr;
      this.k *= f;
      this.x *= f;
      this.y *= f;
    } else this.k = dpr;
    Object.assign(this, { w, h, dpr });
    for (const c of [this.canvas, this.#base.canvas, this.#spare.canvas]) {
      c.width = w;
      c.height = h;
    }
    this.#tether();
    this.refresh();
    this.#frame(); // now, so the resized canvas never flashes empty
  }

  /** Screen position (CSS pixels) to board position. */
  toBoard(px, py) {
    return [(px * this.dpr + Math.round(this.x)) / this.k, (py * this.dpr + Math.round(this.y)) / this.k];
  }

  /** And back. */
  fromBoard(x, y) {
    return [(x * this.k - Math.round(this.x)) / this.dpr, (y * this.k - Math.round(this.y)) / this.dpr];
  }

  get view() {
    const [x, y] = this.toBoard(this.w / this.dpr / 2, this.h / this.dpr / 2);
    return { zoom: this.zoom, x, y };
  }

  /** A notebook stays on the screen: it only goes up and down, and also sideways once
   *  it is too wide to fit. */
  #tether() {
    if (this.kind !== 'notebook' || !this.w) return;
    const { k, w, h, dpr } = this, wide = PAGE.w * k, side = AROUND * dpr, head = this.head * dpr;
    this.x = wide + 2 * side <= w ? (wide - w) / 2 : Math.min(wide + side - w, Math.max(-side, this.x));
    const end = (this.pages * PAGE.step - PAGE.step + PAGE.h) * k + 48 * dpr;
    this.y = Math.max(-head, Math.min(end - h, this.y));
  }

  /** The top of a page, as wide as the screen allows. */
  pageView(page = 0) {
    const w = this.w / this.dpr, h = this.h / this.dpr;
    const zoom = Math.max(MIN_ZOOM, Math.min(1.25, (w - 2 * AROUND) / PAGE.w));
    return { zoom, x: PAGE.w / 2, y: page * PAGE.step + (h / 2 - this.head) / zoom };
  }

  /** The page in the middle of the screen, counting from 0. */
  get page() {
    return Math.min(this.pages - 1, Math.max(0, Math.floor((this.y + this.h / 2) / this.k / PAGE.step)));
  }

  /** Can this point be written on? */
  onPaper([x, y]) {
    if (this.kind !== 'notebook') return true;
    return x >= 0 && x <= PAGE.w && y >= 0 && y < this.pages * PAGE.step && y % PAGE.step <= PAGE.h;
  }

  /** Keep a point close to the paper. */
  within([x, y]) {
    if (this.kind !== 'notebook') return [x, y];
    const foot = (this.pages - 1) * PAGE.step + PAGE.h;
    return [Math.min(PAGE.w + OVER, Math.max(-OVER, x)), Math.min(foot + OVER, Math.max(-OVER, y))];
  }

  /** Fit a pasted picture below the pens, on the visible part of the current sheet. */
  imageBox(w, h) {
    let [left, top, right, bottom] = this.window;
    top += Math.min(this.head / this.zoom, (bottom - top) / 2);
    if (this.kind === 'notebook') {
      const page = this.page * PAGE.step;
      left = Math.max(left, 0);
      right = Math.min(right, PAGE.w);
      // At high zoom the gap between sheets can fill the screen.
      const room = (bottom - top) / 3;
      bottom = Math.min(bottom, page + PAGE.h);
      if (bottom - top < room) {
        this.pan(0, (bottom - room - top) * this.zoom);
        top = bottom - room;
      }
      top = Math.max(top, page);
    }
    const scale = Math.min(1 / this.zoom, 0.75 * (right - left) / w, 0.75 * (bottom - top) / h);
    const x = (left + right - w * scale) / 2, y = (top + bottom - h * scale) / 2;
    return [x, y, x + w * scale, y + h * scale];
  }

  /** How far these strokes should move, so that they do not end up off the paper. */
  land(strokes, dx, dy) {
    if (this.kind !== 'notebook') return [dx, dy];
    const [x0, y0, x1, y1] = strokes.map(extent).reduce((a, b) => a.map((v, i) => Math[i < 2 ? 'min' : 'max'](v, b[i])));
    const top = Math.min(this.pages - 1, Math.max(0, Math.floor(((y0 + y1) / 2 + dy + (PAGE.step - PAGE.h) / 2) / PAGE.step))) * PAGE.step;
    const fit = (a, b, from, to) => (b - a > to - from ? 0 : Math.max(0, from - a) + Math.min(0, to - b));
    dx += fit(x0 + dx, x1 + dx, 0, PAGE.w);
    dy += fit(y0 + dy, y1 + dy, top, top + PAGE.h);
    return [dx, dy];
  }

  /** There is a blank page after the last one with something on it. */
  #leaf(added = this.strokes) {
    if (this.kind !== 'notebook') return;
    const pages = Math.max(this.order.slots.length + 1, pageCount(added), added === this.strokes ? 1 : this.pages);
    if (pages === this.pages) return;
    this.pages = pages;
    this.#tether();
    this.refresh();
    this.onview();
  }

  /** The automatic spare at the end is available for writing, but doesn't
   *  appear as an extra blank sheet in the overview or the PDF. */
  get sheetCount() {
    return Math.max(1, this.pages - 1);
  }

  arrange(order, restored = []) {
    const gone = [], add = [...restored];
    for (const s of this.strokes) {
      const next = order.display(s, this.order);
      if (next === s) continue;
      gone.push(s);
      if (next) add.push(next);
    }
    this.order = order;
    this.change(add, gone);
    this.#leaf(); // even removing a blank sheet can make the book shorter
    this.refresh();
    this.onview();
  }

  setKind(kind) {
    if (kind === this.kind) return;
    this.kind = kind;
    this.pages = 1;
    this.#leaf();
    this.#tether();
    this.refresh();
  }

  /** The pages in this part of the board, as [x, y, w, h]. */
  #pagesIn(y0, y1) {
    const out = [];
    for (let i = Math.max(0, Math.floor(y0 / PAGE.step)); i < this.pages && i * PAGE.step < y1; i++) {
      const top = i * PAGE.step;
      if (top + PAGE.h >= y0) out.push([0, top, PAGE.w, PAGE.h]);
    }
    return out;
  }

  // Keep only nearby sheets. Index a page on first sight, so a pen update or
  // pan need never walk the whole book, even for a stroke spanning two pages.
  #page(top) {
    let page = this.#sheets.get(top);
    if (page) this.#sheets.delete(top);
    else {
      if (this.#sheets.size >= CACHE) this.#forget(this.#sheets.keys().next().value);
      const ink = this.strokes.filter(({ box }) => box[3] > top && box[1] < top + PAGE.h);
      page = { ink, picture: null };
    }
    this.#sheets.set(top, page);
    return page;
  }

  #forget(top) {
    const { picture } = this.#sheets.get(top);
    if (picture) picture.width = 0; // give the canvas memory back on iPad
    this.#sheets.delete(top);
  }

  #invalidate(box) {
    for (const top of this.#sheets.keys()) {
      if (!box || (box[3] > top && box[1] < top + PAGE.h)) this.#forget(top);
    }
  }

  #near(y0, y1) {
    if (this.kind !== 'notebook') return this.strokes;
    const lists = this.#pagesIn(y0, y1).map(([, top]) => this.#page(top).ink);
    if (lists.length < 2) return lists[0] ?? [];
    // A stroke across a page break must be drawn only once, in the right order.
    return [...new Set(lists.flat())].sort(inOrder);
  }

  /** Until the context is restored, draw on the paper only. It must be aimed already. */
  #trim(ctx, y0 = this.#at.y / this.#at.k, y1 = (this.#at.y + this.h) / this.#at.k) {
    ctx.save();
    if (this.kind !== 'notebook') return;
    ctx.beginPath();
    for (const p of this.#pagesIn(y0, y1)) ctx.rect(...p);
    ctx.clip();
  }

  /** Put board point (x, y) in the middle of the screen. */
  set view({ zoom, x, y }) {
    this.k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) * this.dpr;
    this.x = x * this.k - this.w / 2;
    this.y = y * this.k - this.h / 2;
    this.#tether();
    this.draw();
    this.onview();
  }

  pan(dx, dy) {
    this.x += dx * this.dpr;
    this.y += dy * this.dpr;
    this.#tether();
    this.draw();
    this.onview();
  }

  zoomAt(px, py, factor, dx = 0, dy = 0) {
    const k = Math.min(MAX_ZOOM * this.dpr, Math.max(MIN_ZOOM * this.dpr, this.k * factor));
    const f = k / this.k;
    this.x = (this.x + (px + dx) * this.dpr) * f - px * this.dpr;
    this.y = (this.y + (py + dy) * this.dpr) * f - py * this.dpr;
    this.k = k;
    this.#tether();
    this.draw();
    this.onview();
  }

  /** Keep sliding after a flick, slowing down like any iPad list. Speeds in px/ms. */
  coast(vx, vy) {
    this.halt();
    if (calm.matches || Math.hypot(vx, vy) < 0.1) return;
    let last = performance.now();
    const step = (now) => {
      const dt = Math.min(50, Math.max(0, now - last));
      last = now;
      this.pan(vx * dt, vy * dt);
      const drag = 0.9965 ** dt; // closer to 1 slides further
      vx *= drag;
      vy *= drag;
      this.#motion = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : 0;
    };
    this.#motion = requestAnimationFrame(step);
  }

  /** Move to a view smoothly. */
  glide(to) {
    this.halt();
    if (calm.matches) return void (this.view = to);
    const from = this.view;
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, Math.max(0, (now - start) / 260));
      const e = 1 - (1 - t) ** 3;
      this.view = {
        zoom: from.zoom * (to.zoom / from.zoom) ** e,
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e,
      };
      this.#motion = t < 1 ? requestAnimationFrame(step) : 0;
    };
    this.#motion = requestAnimationFrame(step);
  }

  halt() {
    cancelAnimationFrame(this.#motion);
    this.#motion = 0;
  }

  /** The space these strokes take up. Unless told otherwise, all of them. */
  bounds(strokes = this.strokes) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { box } of strokes) {
      b[0] = Math.min(b[0], box[0]);
      b[1] = Math.min(b[1], box[1]);
      b[2] = Math.max(b[2], box[2]);
      b[3] = Math.max(b[3], box[3]);
    }
    return b;
  }

  /** The part of the board on screen. */
  get window() {
    return [...this.toBoard(0, 0), ...this.toBoard(this.w / this.dpr, this.h / this.dpr)];
  }

  /** A view that shows everything written, or null if the board is empty. */
  overview() {
    if (!this.strokes.length) return null;
    if (this.kind === 'notebook') return this.pageView();
    const b = this.bounds();
    const w = this.w / this.dpr, h = this.h / this.dpr;
    const zoom = Math.max(MIN_ZOOM, Math.min(1, (w - 80) / (b[2] - b[0]), (h - 220) / (b[3] - b[1])));
    // A little low, to clear the rail and pens.
    return { zoom, x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2 - 50 / zoom };
  }

  get inkInSight() {
    if (this.kind === 'notebook') return true; // it is never far
    const seen = this.window;
    return this.strokes.some(({ box }) => meet(box, seen));
  }

  /* ----- strokes ----- */

  get top() {
    return this.strokes.length ? this.strokes.at(-1).z : 0;
  }

  /** Add and remove strokes together. */
  change(add, remove) {
    const gone = new Set(remove.map((s) => s.id).filter((id) => this.byId.has(id)));
    let unmarked = false;
    if (gone.size) {
      this.strokes = this.strokes.filter((s) => {
        if (!gone.has(s.id)) return true;
        this.byId.delete(s.id);
        this.#invalidate(s.box);
        this.#points -= s.P.length / 3;
        this.#dirty.push(this.#room([s]));
        this.ghost(s.id, null);
        return false;
      });
      for (const [who, g] of this.held) {
        const rest = g.strokes.filter((s) => !gone.has(s.id));
        if (!rest.length) this.release(who);
        else if (rest.length < g.strokes.length) Object.assign(g, { strokes: rest, picture: null });
      }
      for (const id of gone) if (this.marked.delete(id)) unmarked = true;
    }
    let sort = false;
    for (const s of add) {
      if (this.byId.has(s.id)) continue;
      const last = this.strokes.at(-1);
      if (last && inOrder(last, s) > 0) sort = true;
      this.strokes.push(s);
      this.byId.set(s.id, s);
      this.#invalidate(s.box);
      if (s.kind === 'image' && !s.asset.image) {
        loadImage(s.asset).then(() => {
          if (this.byId.get(s.id) !== s) return;
          for (const g of this.held.values()) if (g.strokes.includes(s)) g.picture = null;
          this.#invalidate(s.box);
          this.#dirty.push(s.box);
          this.draw();
        }).catch(() => {}); // a damaged picture must not stop the rest of a shared board
      }
      this.#points += s.P.length / 3;
      if (this.others.has(s.id)) this.ghost(s.id, s, 50); // draw what is left of it first
      else this.#dirty.push(s.box);
    }
    if (sort) this.strokes.sort(inOrder);
    this.#leaf(gone.size ? this.strokes : add);
    this.draw();
    if (unmarked) this.onmark();
  }

  /** Show these strokes as selected, and no others. */
  mark(strokes) {
    const were = this.selection;
    if (were.length) this.#dirty.push(this.#room(were));
    this.marked = new Set(strokes.map((s) => s.id));
    if (strokes.length) this.#dirty.push(this.#room(strokes));
    this.draw();
    this.onmark();
  }

  get selection() {
    return this.marked.size ? this.strokes.filter((s) => this.marked.has(s.id)) : [];
  }

  /** Someone takes hold of these strokes, to move or resize them. */
  hold(who, strokes) {
    this.release(who);
    this.held.set(who, { strokes, x: 0, y: 0, f: 1, to: [0, 0, 1], last: 0, until: 0, picture: null, spot: null, box: null });
    this.#dirty.push(this.#room(strokes));
    this.draw();
  }

  /** They are now this far from their place, after being made f times the size around
   *  the corner of the board. Someone else's moves come a few times a
   *  second, so each is spread over the time the next will take to arrive. */
  carry(who, x, y, f = 1, took = 0) {
    const g = this.held.get(who), now = performance.now();
    if (took && !calm.matches) Object.assign(g, { to: [x, y, f], last: now, until: now + took });
    else Object.assign(g, { x, y, f, to: [x, y, f], until: 0 });
    this.draw(!took);
  }

  /** And lets go of them. */
  release(who) {
    const g = this.held.get(who);
    if (!g) return;
    this.held.delete(who);
    this.#left.push(g.box);
    this.#dirty.push(this.#room(g.strokes));
    if (g.picture) g.picture.canvas.width = 0; // Safari is slow to give the memory back by itself
    this.draw();
  }

  /** Bring what others are moving closer to where they have it. Returns whether
   *  there is more to come. */
  #approach(now) {
    let more = false;
    for (const g of this.held.values()) {
      if (!g.until) continue;
      const part = now >= g.until ? 1 : (now - g.last) / (g.until - g.last);
      g.x += (g.to[0] - g.x) * part;
      g.y += (g.to[1] - g.y) * part;
      g.f += (g.to[2] - g.f) * part;
      g.last = now;
      if (part === 1) g.until = 0;
      else more = true;
    }
    return more;
  }

  /** The space strokes take up, and the glow around them if they have one. */
  #room(strokes) {
    const [x0, y0, x1, y1] = this.bounds(strokes), m = this.marked.size ? (GLOW * this.dpr) / this.k : 0;
    return [x0 - m, y0 - m, x1 + m, y1 + m];
  }

  /** How far someone else has got with a stroke, or null to forget it. It comes
   *  in pieces. Each is drawn over the time the next will take to arrive, so it
   *  looks written, not pasted. `over` lists what it will take the place of. */
  ghost(id, stroke, took, over) {
    const g = this.others.get(id), now = performance.now();
    if (stroke) {
      took ??= g ? Math.min(250, Math.max(40, now - g.at)) : 60;
      over ??= g?.over ?? [];
      this.others.set(id, { to: stroke, n: Math.min(g?.n ?? 1, stroke.P.length / 3), at: now, took, last: now, shown: g?.shown, over });
    } else if (g) {
      this.others.delete(id);
      if (g.shown) this.#dirty.push(g.shown.box);
    } else return;
    for (const id of over ?? g.over) this.#touch(id);
    this.draw();
  }

  /** Leave these words out of the picture, or null to show them all. */
  hide(id) {
    this.#touch(this.hidden);
    this.#touch((this.hidden = id));
    this.draw();
  }

  #touch(id) {
    const s = this.byId.get(id);
    if (s) this.#dirty.push(this.#room([s]));
  }

  /** Draw the next bit of each. Returns whether there is more to come. */
  #grow(now) {
    let more = false;
    for (const [id, g] of this.others) {
      if (g.done) continue;
      if (g.to.kind === 'text') {
        // Words are shown as they come.
        for (const s of [g.shown, g.to]) if (s) this.#dirty.push(s.box);
        g.shown = g.to;
        g.done = true;
        if (this.byId.has(id)) this.others.delete(id);
        continue;
      }
      const old = g.shown, end = g.to.P.length / 3, left = g.at + g.took - g.last;
      g.n = calm.matches || now >= g.at + g.took ? end : g.n + ((end - g.n) * (now - g.last)) / left;
      g.last = now;
      g.done = g.n >= end;
      if (!g.done) more = true;
      else if (this.byId.has(id)) {
        this.others.delete(id); // finished: the real one takes over
        this.#dirty.push(g.to.box);
        if (old) this.#dirty.push(old.box);
        continue;
      }
      g.shown = cut(g.to, g.n);
      // It mostly just gets longer, so only repaint from where it first differs.
      let same = 0;
      if (old) while (same < old.P.length && old.P[same] === g.shown.P[same]) same++;
      const from = Math.max(0, Math.floor(same / 3) - 2) * 3;
      for (const s of [old, g.shown]) {
        if (s && s.P.length > from) this.#dirty.push(from ? makeStroke({ ...s, P: s.P.slice(from) }).box : s.box);
      }
    }
    return more;
  }

  /** Start again with nothing on the board. */
  reset() {
    this.halt();
    this.strokes = [];
    this.byId.clear();
    this.others.clear();
    this.marked.clear();
    this.held.clear();
    this.hidden = null;
    this.live = null;
    this.#points = 0;
    this.order = new PageOrder();
    this.pages = 1;
    this.refresh();
    this.onmark();
  }

  /** The pen has lifted: keep the live stroke for good. */
  settleLive(stroke) {
    const from = this.live?.baked ?? 0;
    this.live = null;
    this.strokes.push(stroke);
    this.byId.set(stroke.id, stroke);
    this.#invalidate(stroke.box);
    this.#points += stroke.P.length / 3;
    const at = this.#at;
    if (this.#stale || at.k !== this.k || this.strokes.at(-2)?.z > stroke.z) {
      this.strokes.sort(inOrder);
      this.refresh();
      this.#leaf([stroke]);
      return;
    }
    const { ctx } = this.#base;
    this.#aim(ctx);
    this.#trim(ctx);
    this.#ink(ctx, stroke, from ? shape(stroke, from) : undefined);
    ctx.restore();
    const box = this.#union(this.#liveBox, this.#toScreen(stroke.box));
    this.#liveBox = null;
    this.#show(box);
    if (this.held.size) this.draw(); // it may have been drawn over
    this.#leaf([stroke]);
  }

  /** Forget the live stroke. */
  dropLive() {
    if (this.live?.baked) this.refresh();
    this.live = null;
    this.draw();
  }

  /* ----- painting ----- */

  /** Ask for a new frame. `now` paints straight away instead of waiting for one:
   *  Safari hands out frames at half speed to a page inside another page. */
  draw(now) {
    if (now && performance.now() - this.#painted > 7) this.#frame();
    else this.#raf ||= requestAnimationFrame(this.#frame);
  }

  /** Repaint everything from scratch on the next frame. */
  refresh() {
    this.#invalidate();
    this.#stale = true;
    this.draw();
  }

  #frame = () => {
    cancelAnimationFrame(this.#raf);
    this.#raf = 0;
    this.#painted = performance.now();
    if (!this.w) return;
    if (this.others.size && this.#grow(this.#painted)) this.draw();
    if (this.held.size && this.#approach(this.#painted)) this.draw();
    const at = this.#at, k = this.k, x = Math.round(this.x), y = Math.round(this.y);
    const moved = x !== at.x || y !== at.y;
    const book = this.kind === 'notebook';
    // A pinch can reveal several more sheets in a single frame. The old
    // viewport alone has no pixels for any of that newly exposed paper.
    const moving = k !== at.k || (moved && (this.#settle || this.zoom <= 1));
    if (book && moving && !this.#stale && !this.live && !this.hidden && !this.held.size && !this.others.size &&
        this.h <= (CACHE - 1) * PAGE.step * k) {
      return this.#preview(k, x, y);
    }
    let all = true;
    if (this.#stale) this.#repaint(k, x, y);
    else if (k !== at.k) {
      const f = k / at.k;
      if (book || this.live || this.#points < HEAVY || f < 0.6 || f > 2) this.#repaint(k, x, y);
      else return this.#stretch(f, x, y);
    } else if (moved) this.#slide(x, y);
    else all = !!this.#settle; // back at the original scale: restore the whole sharp picture
    clearTimeout(this.#settle);
    this.#settle = 0;

    if (!this.#desk.hidden) {
      this.#desk.hidden = true;
      this.#desk.replaceChildren();
    }

    let patches = this.#dirty.map((b) => this.#toScreen(b)).filter(Boolean);
    this.#dirty = [];
    // A great many small patches are quicker to paint as one.
    if (patches.length > 40) patches = [patches.reduce((a, b) => this.#union(a, b))];
    const area = patches.reduce((sum, [, , w, h]) => sum + w * h, 0);
    if (area > this.w * this.h) {
      this.#repaint(k, x, y);
      all = true;
    } else {
      for (const p of patches) {
        this.#paint(this.#base.ctx, ...p);
        if (!all) this.#show(p);
      }
    }
    if (all) this.#show([0, 0, this.w, this.h]);
    this.#drawOver(all);
  };

  #repaint(k, x, y) {
    this.#at = { k, x, y };
    this.#stale = false;
    this.#dirty = [];
    this.#paint(this.#base.ctx, 0, 0, this.w, this.h);
    if (this.kind === 'notebook' && this.strokes.length && window.requestIdleCallback) {
      // Prepare the centre and its neighbours one at a time between gestures.
      const at = this.#at, queue = [this.page, this.page - 1, this.page + 1];
      const warm = () => {
        if (at !== this.#at || this.#stale || this.#settle || this.live || this.#motion || this.#raf) return;
        const page = queue.shift();
        if (page >= 0 && page < this.pages) this.#picture(page * PAGE.step);
        if (queue.length) requestIdleCallback(warm);
      };
      requestIdleCallback(warm);
    }
  }

  /** Slide the finished picture along and paint only what came into view. */
  #slide(x, y) {
    const { w, h } = this, at = this.#at, dx = x - at.x, dy = y - at.y;
    if (Math.abs(dx) >= w || Math.abs(dy) >= h) return this.#repaint(at.k, x, y);
    const next = this.#spare;
    next.ctx.setTransform(1, 0, 0, 1, 0, 0);
    next.ctx.drawImage(this.#base.canvas, -dx, -dy);
    this.#spare = this.#base;
    this.#base = next;
    at.x = x;
    at.y = y;
    if (dx) this.#paint(next.ctx, dx > 0 ? w - dx : 0, 0, Math.abs(dx), h);
    if (dy) this.#paint(next.ctx, 0, dy > 0 ? h - dy : 0, w, Math.abs(dy));
  }

  #picture(top) {
    const page = this.#page(top);
    if (!page.picture) {
      const { canvas, ctx } = layer();
      canvas.width = PAGE.w * PREVIEW;
      canvas.height = PAGE.h * PREVIEW;
      this.#paint(ctx, 0, 0, canvas.width, canvas.height, { k: PREVIEW, x: 0, y: top * PREVIEW, dpr: 1, preview: true });
      page.picture = canvas;
    }
    return page.picture;
  }

  /** During a pinch, reuse the sharp view if it covers the screen. Otherwise
   *  each visible page needs painting only once at a fixed size, even when
   *  zooming all the way out and in again. Eight pictures take at most 18 MB. */
  #preview(k, x, y) {
    const { w, h, dpr } = this, at = this.#at, f = k / at.k, desk = this.#desk;
    const dx = at.x * f - x, dy = at.y * f - y;
    const showing = new Set();
    // Transform existing layers on the compositor. Copying the entire screen
    // between high-DPI canvases on every pinch event quickly falls behind.
    const place = (canvas, x, y, size) => {
      showing.add(canvas);
      if (!canvas.parentNode) desk.append(canvas);
      canvas.style.transform = `translate3d(${x / dpr}px,${y / dpr}px,0) scale(${size / dpr})`;
    };
    if (desk.hidden) {
      desk.hidden = false;
      desk.style.backgroundColor = SURFACES[this.surface].desk;
    }
    if (!this.#dirty.length && at.k >= PREVIEW && dx <= 0 && dy <= 0 && dx + w * f >= w && dy + h * f >= h) {
      place(this.#base.canvas, dx, dy, f);
    } else {
      for (const [, top] of this.#pagesIn(y / k, (y + h) / k)) {
        place(this.#picture(top), -x, top * k - y, k / PREVIEW);
      }
    }
    for (const canvas of [...desk.children]) if (!showing.has(canvas)) canvas.remove();
    this.#sharpen();
  }

  #sharpen() {
    clearTimeout(this.#settle);
    this.#settle = setTimeout(() => {
      // A delayed frame may already have the next pinch waiting for it.
      if (this.#raf) return this.#sharpen();
      this.#stale = true;
      this.draw();
    }, 85);
  }

  /** On a very full board, zoom the picture itself and sharpen it afterwards. */
  #stretch(f, x, y) {
    const { screen: s, w, h } = this, at = this.#at;
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.fillStyle = SURFACES[this.surface][this.kind === 'notebook' ? 'desk' : 'bg'];
    s.fillRect(0, 0, w, h);
    s.drawImage(this.#base.canvas, at.x * f - x, at.y * f - y, w * f, h * f);
    for (const g of this.held.values()) {
      g.box = this.#place(g, true);
      this.#lay(g);
    }
    this.#sharpen();
  }

  /** A small picture for the home page: what is written on this part of the board,
   *  or else all of it, from close enough to recognise. */
  snapshot(w = 480, h = 300) {
    if (this.kind === 'notebook') {
      // The page you were on, upright. If that is the blank one, the one before.
      [w, h] = [300, 424];
      const i = Math.max(0, Math.min(this.page, this.pages - 2)), k = w / PAGE.w;
      return this.#shot(w, h, { k, x: 0, y: Math.round(i * PAGE.step * k), dpr: 1 });
    }
    const seen = this.window, near = this.strokes.filter(({ box }) => meet(box, seen));
    let [x0, y0, x1, y1] = this.bounds(near.length ? near : undefined);
    if (near.length) [x0, y0, x1, y1] = [Math.max(x0, seen[0]), Math.max(y0, seen[1]), Math.min(x1, seen[2]), Math.min(y1, seen[3])];
    const k = Math.min(1.6, (w - 80) / (x1 - x0), (h - 90) / (y1 - y0));
    return this.#shot(w, h, { k, x: Math.round(((x0 + x1) * k - w) / 2), y: Math.round(((y0 + y1) * k - h) / 2), dpr: 1.5 });
  }

  /** A whole sheet, without the selection frame or any live pen stroke. */
  async thumbnail(i) {
    const top = i * PAGE.step;
    const images = this.#page(top).ink.filter((s) => s.kind === 'image' && !s.asset.image);
    if (images.length) await Promise.allSettled(images.map((s) => loadImage(s.asset)));
    return this.#shot(PAGE.w / 3, PAGE.h / 3, { k: 1 / 3, x: 0, y: top / 3, dpr: 1, preview: true });
  }

  #shot(w, h, at) {
    const { canvas, ctx } = layer();
    canvas.width = w;
    canvas.height = h;
    this.#paint(ctx, 0, 0, w, h, at);
    const src = canvas.toDataURL('image/jpeg', 0.8);
    canvas.width = 0;
    return src;
  }

  /** Everything written, as one picture: three pixels per unit, or as many as
   *  fit in the largest picture every iPad can make. */
  picture(page = this.page) {
    const top = page * PAGE.step, book = this.kind === 'notebook';
    const [x0, y0, x1, y1] = book ? [0, top, PAGE.w, top + PAGE.h] : this.bounds(), edge = book ? 0 : 40;
    const w = x1 - x0 + 2 * edge, h = y1 - y0 + 2 * edge;
    const k = Math.min(3, Math.sqrt(4096 ** 2 / (w * h)), 16000 / Math.max(w, h));
    const { canvas, ctx } = layer();
    canvas.width = Math.max(1, Math.floor(w * k));
    canvas.height = Math.max(1, Math.floor(h * k));
    const at = { k, x: Math.round((x0 - edge) * k), y: Math.round((y0 - edge) * k), dpr: Math.max(1, k) };
    this.#paint(ctx, 0, 0, canvas.width, canvas.height, at);
    return canvas;
  }

  /** Paint paper and ink into one rectangle of a layer. */
  #paint(ctx, x, y, w, h, at = this.#at) {
    const { k, x: ox, y: oy } = at;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    this.#sheet(ctx, x, y, w, h, at);
    this.#aim(ctx, at);
    this.#trim(ctx, (y + oy) / k, (y + h + oy) / k);
    const x0 = (x + ox) / k, y0 = (y + oy) / k, x1 = (x + w + ox) / k, y1 = (y + h + oy) / k;
    const screen = at === this.#at;
    const ink = this.#near(y0, y1), rect = [x0, y0, x1, y1];
    const out = new Set(screen ? [this.hidden] : []);
    if (screen) {
      for (const [id, { over }] of this.others) for (const o of [id, ...over]) out.add(o);
      for (const { strokes } of this.held.values()) for (const s of strokes) out.add(s.id);
      // Under all the ink, so that it never covers what is next to it.
      const m = (GLOW * this.dpr) / k, near = [x0 - m, y0 - m, x1 + m, y1 + m];
      const lit = this.marked.size ? ink.filter((s) => this.marked.has(s.id) && meet(s.box, near) && !out.has(s.id)) : [];
      for (const s of lit) this.#glow(ctx, s, m);
      // But not under highlighter, which would turn another colour.
      for (const s of lit) {
        if (s.kind !== 'hl') continue;
        ctx.save();
        ctx.clip((s.path ||= shape(s)));
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        this.#sheet(ctx, x, y, w, h, at);
        ctx.restore();
      }
    }
    for (const s of ink) {
      if (!meet(s.box, rect) || out.has(s.id)) continue;
      if (at.preview && s.kind === 'ball' && s.P.length > 3) {
        // For a small preview, stroke the same centre line directly. Building
        // thousands of fine outlines here would stall the first zoom out.
        ctx.strokeStyle = SURFACES[this.surface].ink[s.color];
        ctx.lineWidth = s.w;
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.beginPath();
        spine(s.P, ctx);
        ctx.stroke();
      } else this.#ink(ctx, s);
    }
    if (screen) {
      for (const { shown } of this.others.values()) if (shown) this.#ink(ctx, shown);
      if (this.live?.baked) {
        const s = { ...this.live, P: this.live.points().P, live: true };
        this.#ink(ctx, s, shape(s, 0, s.baked));
      }
    }
    ctx.restore();
    ctx.restore();
  }

  #sheet(ctx, x, y, w, h, { k, x: ox, y: oy, dpr = this.dpr }) {
    const look = SURFACES[this.surface];
    if (this.kind === 'notebook') {
      // The desk, and on it whatever pages are in sight.
      ctx.fillStyle = look.desk;
      ctx.fillRect(x, y, w, h);
      const thin = Math.max(1, Math.round(dpr / 2));
      for (const [px, py, pw, ph] of this.#pagesIn((y + oy) / k, (y + h + oy) / k)) {
        const a = Math.round(px * k) - ox, b = Math.round(py * k) - oy, c = Math.round((px + pw) * k) - ox, d = Math.round((py + ph) * k) - oy;
        const [l, t, r, f] = overlap([a, b, c, d], [x, y, x + w, y + h]);
        ctx.fillStyle = look.edge;
        ctx.fillRect(a - thin, b - thin, c - a + 2 * thin, d - b + 2 * thin);
        if (r <= l || f <= t) continue;
        ctx.save();
        ctx.beginPath();
        ctx.rect(l, t, r - l, f - t);
        ctx.clip(); // the ruling may begin a line early
        this.#ruled(ctx, l, t, r - l, f - t, { k, x: ox, y: oy, dpr });
        ctx.restore();
      }
    } else this.#ruled(ctx, x, y, w, h, { k, x: ox, y: oy, dpr });
  }

  #ruled(ctx, x, y, w, h, { k, x: ox, y: oy, dpr }) {
    const look = SURFACES[this.surface];
    ctx.fillStyle = look.bg;
    ctx.fillRect(x, y, w, h);
    if (this.paper === 'plain') return;
    let gap = PITCH[this.paper] * k;
    const least = this.kind === 'notebook' ? 4 : 11; // on a page, lines should not come and go
    while (gap < least * dpr) gap *= 2;
    // Whole pixels only, so lines stay crisp and line up when the board slides.
    const lines = (from, size, offset) => {
      const out = [];
      for (let i = Math.floor((from + offset) / gap) - 1; i * gap - offset < from + size + 2; i++) out.push(Math.round(i * gap) - offset);
      return out;
    };
    const across = lines(y, h, oy);
    if (this.paper === 'dotted') {
      const r = Math.max(2, Math.round(dpr * 1.4));
      ctx.fillStyle = look.dot;
      for (const px of lines(x, w, ox)) for (const py of across) ctx.fillRect(px, py, r, r);
      return;
    }
    const thin = Math.max(1, Math.round(dpr / 2));
    ctx.fillStyle = look.line;
    for (const py of across) ctx.fillRect(x, py, w, thin);
    if (this.paper === 'squared') for (const px of lines(x, w, ox)) ctx.fillRect(px, y, thin, h);
  }

  #aim(ctx, { k, x, y } = this.#at) {
    ctx.setTransform(k, 0, 0, k, -x, -y);
  }

  #ink(ctx, s, path) {
    const look = SURFACES[this.surface];
    if (s.kind === 'image') {
      const [x, y, right, bottom] = s.box;
      if (s.asset.image) ctx.drawImage(s.asset.image, x, y, right - x, bottom - y);
      return;
    }
    if (s.kind === 'text') return drawText(ctx, s, look.ink[s.color]);
    path ??= s.path ||= shape(s);
    if (s.kind === 'hl') {
      ctx.globalCompositeOperation = look.mix;
      ctx.globalAlpha = look.strength;
      ctx.fillStyle = look.hl[s.color];
      ctx.fill(path);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    } else {
      ctx.fillStyle = look.ink[s.color];
      ctx.fill(path);
    }
  }

  /** The light around a stroke that is selected, reaching this far. */
  #glow(ctx, s, m) {
    ctx.fillStyle = ctx.strokeStyle = SURFACES[this.surface].glow;
    if (s.kind === 'image') return; // the selection frame leaves transparent areas clear
    const path = new Path2D();
    if (s.kind === 'text') {
      const [x0, y0, x1, y1] = extent(s);
      path.roundRect(x0 - m, y0, x1 - x0 + 2 * m, y1 - y0, m);
      return ctx.fill(path);
    }
    spine(s.P, path);
    if (s.P.length === 3) path.lineTo(s.P[0] + 0.01, s.P[1]); // a dot
    ctx.lineWidth = s.w + 2 * m;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.stroke(path);
  }

  /** Draw what lies on top of the finished picture: strokes on the move, and the one
   *  under the pen. */
  #drawOver(all) {
    const held = [...this.held.values()], under = this.#left.splice(0);
    for (const g of held) under.push(g.box, (g.box = this.#place(g)));
    const live = this.#liveNow();
    if (live || this.#liveBox) under.push(this.#union(this.#liveBox, live?.box));
    this.#liveBox = live?.box ?? null;
    if (!all) for (const box of under) this.#show(box);
    for (const g of held) this.#lay(g);
    if (!live) return;
    this.#aim(this.screen);
    this.#trim(this.screen);
    this.#ink(this.screen, live.stroke, live.path);
    this.screen.restore();
  }

  /** Where strokes on the move are on the screen by now, or null if they are out of
   *  sight. Makes a picture of them if there is none that will do: it has all that can
   *  be seen of them, and some way around. A `rough` one may be of another size, and
   *  so may that of strokes being resized, for a while. */
  #place(g, rough) {
    const { w, h } = this, k = this.k * g.f, x = Math.round(this.x), y = Math.round(this.y);
    const dx = Math.round(g.x * this.k), dy = Math.round(g.y * this.k), b = this.#room(g.strokes);
    const whole = [Math.floor(b[0] * k), Math.floor(b[1] * k), Math.ceil(b[2] * k), Math.ceil(b[3] * k)];
    const sight = [x - dx, y - dy, x - dx + w, y - dy + h], need = overlap(whole, sight);
    if (need[2] <= need[0] || need[3] <= need[1]) return null;
    let p = g.picture;
    const near = p && g.f !== 1 && k < p.k * 1.3 && k > p.k * 0.6;
    const will = p && p.surface === this.surface && (p.k === k ? covers(p.part, need)
      : near && covers(p.part.map((v, i) => (v * k) / p.k + (i < 2 ? -3 : 3)), need));
    if (!p || (!rough && !will)) {
      const [m, n] = [w >> 2, h >> 2];
      const part = overlap(whole, [sight[0] - m, sight[1] - n, sight[2] + m, sight[3] + n]);
      const canvas = p?.canvas ?? document.createElement('canvas'), ctx = canvas.getContext('2d');
      canvas.width = part[2] - part[0];
      canvas.height = part[3] - part[1];
      this.#aim(ctx, { k, x: part[0], y: part[1] });
      const there = part.map((v) => v / k), seen = g.strokes.filter((s) => meet(this.#room([s]), there));
      for (const s of seen) if (this.marked.has(s.id)) this.#glow(ctx, s, (GLOW * this.dpr) / this.k);
      ctx.globalCompositeOperation = 'destination-out';
      for (const s of seen) if (s.kind === 'hl') ctx.fill((s.path ||= shape(s)));
      ctx.globalCompositeOperation = 'source-over';
      for (const s of seen) this.#ink(ctx, s);
      p = g.picture = { canvas, k, part, surface: this.surface };
    }
    const f = k / p.k, [x0, y0, x1, y1] = p.part;
    g.spot = [x0 * f + dx - x, y0 * f + dy - y, (x1 - x0) * f, (y1 - y0) * f];
    const [a, c, d, e] = overlap([need[0] + dx - x, need[1] + dy - y, need[2] + dx - x, need[3] + dy - y], [0, 0, w, h]);
    return [a, c, d - a, e - c];
  }

  #lay(g) {
    if (!g.box) return;
    this.screen.setTransform(1, 0, 0, 1, 0, 0);
    this.screen.globalCompositeOperation = g.strokes.some((s) => s.kind === 'image') ? 'source-over' : SURFACES[this.surface].over;
    this.screen.drawImage(g.picture.canvas, ...g.spot);
    this.screen.globalCompositeOperation = 'source-over';
  }

  /** The stroke under the pen as it now stands, and the patch of screen it is on. */
  #liveNow() {
    const s = this.live;
    if (!s) return null;
    const { P, sure } = s.points();
    const stroke = { ...s, P, live: true };
    // A very long scribble: move the part that can no longer change into the
    // finished picture, so each frame costs the same however long it gets.
    if (s.kind !== 'hl' && sure - s.baked > 400) {
      this.#aim(this.#base.ctx);
      this.#trim(this.#base.ctx);
      this.#ink(this.#base.ctx, stroke, shape(stroke, s.baked, sure - 3));
      this.#base.ctx.restore();
      s.baked = sure - 3;
    }
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = s.baked * 3; i < P.length; i += 3) {
      b[0] = Math.min(b[0], P[i]);
      b[1] = Math.min(b[1], P[i + 1]);
      b[2] = Math.max(b[2], P[i]);
      b[3] = Math.max(b[3], P[i + 1]);
    }
    const m = s.w + (12 * this.dpr) / this.k;
    return { stroke, path: shape(stroke, s.baked), box: this.#toScreen([b[0] - m, b[1] - m, b[2] + m, b[3] + m]) };
  }

  /** Copy a patch of the finished picture to the screen. */
  #show(r) {
    if (!r) return;
    this.screen.setTransform(1, 0, 0, 1, 0, 0);
    this.screen.drawImage(this.#base.canvas, ...r, ...r);
  }

  #toScreen([x0, y0, x1, y1]) {
    const { k, x, y } = this.#at;
    const a = Math.max(0, Math.floor(x0 * k - x) - 2), b = Math.max(0, Math.floor(y0 * k - y) - 2);
    const c = Math.min(this.w, Math.ceil(x1 * k - x) + 2), d = Math.min(this.h, Math.ceil(y1 * k - y) + 2);
    return c > a && d > b ? [a, b, c - a, d - b] : null;
  }

  #union(p, q) {
    if (!p || !q) return p || q;
    const x = Math.min(p[0], q[0]), y = Math.min(p[1], q[1]);
    return [x, y, Math.max(p[0] + p[2], q[0] + q[2]) - x, Math.max(p[1] + p[3], q[1] + q[3]) - y];
  }
}
