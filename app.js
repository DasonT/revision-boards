// The app: what the pen, fingers, mouse and buttons do.

import { ask, onPerson, ready, remembered, sendCode, signOut, whoIsIt, withCode, withGoogle } from './account.js';
import { Board, ME, PAGE, PITCH, SURFACES } from './board.js';
import { cloud } from './cloud.js';
import { Editor } from './editor.js';
import { browserFiles, download, toImage, toPdf } from './export.js';
import { readImage } from './images.js';
import { EVEN, Trace, carve, caught, figure, makeStroke, moved, pack, scaled, touched, unpack } from './ink.js';
import { Library, called, menu } from './library.js';
import { Live } from './live.js';
import { ORDER_ID, PageOrder, sheetOf } from './notebook.js';
import { pageBrowser } from './pages.js';
import { Lasso } from './select.js';
import { Shelf, isBoardId, isCode, newBoardId, newId } from './shelf.js';
import { baseline, letterAt, lineHeight, makeText, plain } from './text.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const canvas = $('board');
const board = new Board(canvas);
const editor = new Editor($('type'), board);
const lasso = new Lasso($('loop'), $('frame'), board);

/* ---------- choices remembered on this device ---------- */

const TITLE = 'Revision boards';
const KEY = 'revision-boards';
// The choice is remembered by its place here, so a new size goes at the end; ORDER is how they are shown.
const SIZES = { pen: [1.6, 2.4, 3.8, 1], hl: [14, 22, 34], eraser: [8, 16, 30], text: [20, 26, 40] };
const ORDER = { pen: [3, 0, 1, 2] };
const prefs = {
  tool: 0, // 0-4 is a pen, by colour; otherwise 'hl', 'text', 'eraser' or 'select'
  size: { pen: 1, hl: 1, eraser: 1, text: 1 },
  pen: 0, // the last pen, which shapes are drawn with
  shape: 'line', // or 'arrow', 'box', 'oval'
  hl: 0,
  ink: 0, // what colour to type in
  whole: true, // the eraser takes whole strokes
  finger: null, // draw with a finger? null: until a pencil turns up
  pencil: false,
  paper: 'squared',
  surface: null, // null: follow the device's light or dark setting
  person: null, // whose these last few are
  board: null, // the one that is open; '' on the home page, null if there has never been one
  code: null, // what others can type to ask to join it, once it is shared
  view: null, // which part of it is on screen
  start: null, // the address the Home Screen app was made with
};
try {
  const saved = JSON.parse(localStorage.getItem(KEY));
  Object.assign(prefs, saved, { size: { ...prefs.size, ...saved.size } });
  if (typeof prefs.tool === 'number') prefs.pen = prefs.tool;
} catch {}
const remember = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {}
};

const kind = () => (typeof prefs.tool === 'number' ? 'pen' : prefs.tool);
const sort = () => (kind() === 'shape' ? 'pen' : kind()); // shapes share the widths of the pens
const handles = () => kind() === 'text' || kind() === 'select'; // these pick things up
const fingerDraws = () => prefs.finger ?? !prefs.pencil;

/* ---------- saving ---------- */

let me = null; // who is signed in: { id, email }
let shelf = null; // their boards on this device
let library = null; // and their home page
let store = null; // of the open board; there is none on the home page
let name = ''; // the open board's
let opening = true; // still finding out what is on this board
let openTimer = 0;
let fit = false; // nobody has looked around yet, so show all there is
const ghosts = new Map(); // strokes other people are part-way through: id -> when to give up on them
const movers = new Map(); // people who are moving something: who -> when to give up on them

const on = {
  strokes(added, removed) {
    const book = board.kind === 'notebook';
    const row = book && added.findLast(([id]) => id === ORDER_ID);
    const order = book && (row || removed.includes(ORDER_ID)) && PageOrder.read(row?.[1]);
    let follow;
    if (order && order.pack()[5] !== board.order.pack()[5]) {
      finishPage();
      // Local undo entries use the previous page coordinates. Do not replay
      // them over a different order received from another device.
      past.length = future.length = 0;
      if (!opening) {
        const i = board.page, j = order.index(board.order.slot(i)) ?? i;
        follow = board.view;
        follow.y += (j - i) * PAGE.step;
      }
      board.arrange(order);
    }
    const gone = removed.map((id) => board.byId.get(id)).filter(Boolean);
    const ink = [];
    for (const [id, d] of added) {
      if (id === ORDER_ID) continue;
      const s = board.order.display(unpack(id, d));
      if (s) ink.push(s);
    }
    board.change(ink, gone);
    // The first view was clamped to one sheet until we knew the page count.
    if (book && opening && prefs.view) board.view = prefs.view;
    else if (follow) board.view = follow;
    else if (fit && board.strokes.length) board.view = board.overview();
    if (added.length && $('toast').textContent.includes('cleared')) hideToast(); // it is back
    if (!order && gone.length > 4 && !board.strokes.length) {
      toast('Someone cleared this board.', 'Put it back', () => {
        board.change(gone, []);
        log(gone, []);
        hideToast();
      });
    }
    refreshButtons();
    refreshHint();
    look();
    if (order) pages.draw();
    else pages.refresh(ink, gone);
  },
  settings(value) {
    if (value.paper) prefs.paper = value.paper;
    if (value.kind) become(value.kind);
    remember();
    dress();
    call(value.name);
  },
  status(text, detail, waiting) {
    $('saved').textContent = text;
    $('saved').title = detail;
    $('saved').classList.toggle('loud', /not|full|view|off/i.test(text));
    if (!waiting) opening = fit = false;
    refreshHint();
  },
  /** The owner has taken us off this board, or deleted it. */
  lost() {
    const { id } = store, what = shelf.about(id)?.name || name || 'that one';
    altered = false;
    goHome();
    shelf.drop(id);
    toast(`You can’t open ${what}. It’s in Trash, has been deleted, or its owner hasn’t given you access.`);
  },
  writing(id, d, insteadOf) {
    clearTimeout(ghosts.get(id));
    ghosts.delete(id);
    const so = d && board.order.display(unpack(id, d));
    if (insteadOf) unselect(insteadOf);
    board.ghost(id, so, undefined, insteadOf);
    if (so) ghosts.set(id, setTimeout(() => on.writing(id, null), 8000));
    refreshHint();
  },
  moving(who, ids, x, y, f) {
    const strokes = ids.map((id) => board.byId.get(id)).filter(Boolean), now = performance.now();
    if (ids.length && !strokes.length) return; // we have yet to hear of these
    clearTimeout(movers.get(who)?.timer);
    const { at } = movers.get(who) ?? {}, held = board.held.get(who)?.strokes;
    movers.delete(who);
    if (!strokes.length) return board.release(who);
    if (strokes.some((s) => board.held.get(ME)?.strokes.includes(s))) {
      // Two people have the same thing. Both sides work out who keeps it, alike.
      if (store.me < who) return board.release(who);
      letGo();
      toast(THEIRS);
    }
    unselect(ids);
    if (strokes.length !== held?.length || strokes.some((s, i) => s !== held[i])) board.hold(who, strokes);
    board.carry(who, x, y, f, Math.min(600, Math.max(50, at ? now - at : 80)));
    movers.set(who, { at: now, timer: setTimeout(() => on.moving(who, [], 0, 0, 1), 8000) });
  },
};

/* ---------- undo ---------- */

const past = [];
const future = [];

function log(add, del, saved) {
  if (!add.length && !del.length) return;
  past.push({ add, del });
  if (past.length > 300) past.shift();
  future.length = 0;
  if (saved) refreshButtons();
  else save(add, del);
}

// Only persisted and live ink uses storage coordinates. Clipboard contents
// and undo entries stay in the visible layout.
const packed = (s) => pack(board.order.store(s));

/** `shown`: the others can see this already. */
function save(add, del, shown) {
  altered = true;
  store.change(add.map((s) => [s.id, packed(s)]), del.map((s) => s.id), shown);
  refreshButtons();
}

/** Save whichever of these strokes have come or gone since they were last saved. */
function settle(strokes) {
  const all = [...strokes];
  const add = all.filter((s) => board.byId.has(s.id) && !store.has(s.id));
  const del = all.filter((s) => !board.byId.has(s.id) && store.has(s.id));
  if (add.length || del.length) save(add, del);
}

function step(from, to) {
  if (stroke || rub || loop || hold?.going || !from.length) return;
  for (let done = false; !done && from.length; ) {
    const was = from.pop();
    to.push(was);
    if (was.pages) return applyPages(was, from === past);
    let [add, del] = from === past ? [was.del, was.add] : [was.add, was.del];
    // If each took the place of another, because it was moved or reworded, and someone
    // has changed it again since, it is theirs now. Bringing it back would make two.
    if (add.length === del.length && add.every((s, i) => s.z === del[i].z)) add = add.filter((s, i) => board.byId.has(del[i].id));
    add = add.filter((s) => !board.byId.has(s.id));
    del = del.filter((s) => board.byId.has(s.id));
    if (!add.length && !del.length) continue; // someone else got there first
    // If this puts back what is selected, it stays selected.
    const ids = new Set(del.map((s) => s.id)), same = board.marked.size && [...board.marked].every((id) => ids.has(id));
    board.change(add, del);
    if (same) select(add);
    save(add, del);
    done = true;
  }
  refreshButtons();
  refreshHint();
  hideToast();
  look();
  pages.draw();
}
const undo = () => retype(editor.past, editor.future) || step(past, future);
const redo = () => retype(editor.future, editor.past) || step(future, past);

/** While you type, undo is about your typing, until there is none left to take back. */
function retype(from, to) {
  if (editor.step(from, to)) refreshWords();
  else stopTyping();
  return !!editor.at;
}

/* ---------- notebook pages ---------- */

const pages = pageBrowser(board, { edit: editPages, jump: goToPage, undo, redo });

function finishPage() {
  board.halt();
  stopTyping();
  if (stroke || rub) finish();
  if (hold) letGo();
  if (loop) endLoop();
  select([]);
}

function goToPage(i) {
  fit = false;
  board.halt();
  board.view = board.pageView(Math.max(0, Math.min(board.sheetCount - 1, i)));
  look();
}

$('leaf').onclick = $('view-pages').onclick = () => {
  if (board.kind !== 'notebook') return;
  show(null);
  if (!store?.canArrange) return toast('Wait for this notebook to finish loading.');
  finishPage();
  hideToast();
  pages.open();
};

function editPages(action, i, to) {
  if (!store?.canArrange) return pages.message('Wait for this notebook to finish loading.');
  const count = board.sheetCount, before = board.order;
  const copy = action === 'duplicate', remove = action === 'delete';
  const position = copy ? i + 1 : i;
  let after;
  try {
    after = before.edit(count, copy ? 'insert' : action, position, to);
  } catch (e) {
    if (e instanceof RangeError) return pages.message('This notebook is full.');
    throw e;
  }
  const ink = copy || remove ? board.strokes.filter((s) => sheetOf(s) === i) : [];
  const added = copy ? ink.map((s, j) => ({ ...moved(s, 0, PAGE.step, newId()), z: board.top + j + 1 })) : [];
  const target = remove ? Math.max(0, Math.min(i, count - 2)) : to ?? position;
  const was = { pages: true, before, after, previous: board.page, target, added, removed: remove ? ink : [] };
  past.push(was);
  if (past.length > 300) past.shift();
  future.length = 0;
  applyPages(was);
}

function applyPages(was, back = false) {
  const order = back ? was.before : was.after, target = back ? was.previous : was.target;
  const add = back ? was.removed : was.added, del = back ? was.added : was.removed;
  select([]);
  if (del.length) board.change([], del);
  board.arrange(order, add);
  altered = true;
  store.change([[ORDER_ID, order.pack()], ...add.map((s) => [s.id, packed(s)])], del.map((s) => s.id), true);
  goToPage(target);
  refreshButtons();
  refreshHint();
  hideToast();
  pages.draw(target);
}

/* ---------- drawing and rubbing out ---------- */

let stroke = null; // { id, pointer, finger, trace, ahead, t }, or { from, to, even } instead of a trace for a shape
let rub = null; // { pointer, finger, at, add, del, seen, next, untold, told, t }

function begin(e, erase) {
  const base = { pointer: e.pointerId, finger: e.pointerType === 'touch', t: performance.now() };
  if (erase) {
    const at = board.toBoard(e.clientX, e.clientY);
    rub = { ...base, at, add: new Map(), del: new Map(), seen: new Set(), next: base.t + (base.finger ? 300 : 0), untold: false, told: false };
    rubTo(rub.at);
    moveRing(e);
    return;
  }
  const hl = kind() === 'hl';
  const shape = kind() === 'shape', at = board.within(board.toBoard(e.clientX, e.clientY));
  const trace = shape ? null : new Trace();
  const s = (stroke = { ...base, id: newId(), trace, ahead: [], from: at, to: at });
  if (trace) sample(e);
  board.live = {
    kind: hl ? 'hl' : 'ball',
    color: hl ? prefs.hl : shape ? prefs.pen : prefs.tool,
    w: SIZES[sort()][prefs.size[sort()]],
    q: Math.max(4, Math.round(16 * board.zoom)),
    baked: 0,
    points: () => shape ? { P: outlined(), sure: 0 } : ({ P: onBoard(trace.soFar(s.ahead)), sure: trace.kept.length }),
  };
  board.draw(true);
  refreshHint();
}

const onBoard = (pts) => {
  const P = [];
  for (const q of pts) P.push(...board.within(board.toBoard(q.x, q.y)), q.p);
  return P;
};

/** The shape being drawn. */
const outlined = () => figure(prefs.shape, stroke.from, stroke.to, board.live.w, board.zoom, stroke.even);

/** The stroke being written, made from these points. */
const made = (P) => {
  const { kind, color, w, q } = board.live;
  return makeStroke({ id: stroke.id, kind, color, w, z: board.top + 1, q, P });
};

const sample = (e, type = e.pointerType) =>
  stroke.trace.add(e.clientX, e.clientY, type === 'pen' ? Math.max(0.02, e.pressure) : EVEN, e.timeStamp);

/** Every reading since the last frame. A Pencil reports faster than the screen refreshes. */
const readings = (e) => {
  const all = e.getCoalescedEvents?.();
  return all?.length ? all : [e];
};

function follow(e) {
  if (stroke && !stroke.trace) {
    stroke.to = board.within(board.toBoard(e.clientX, e.clientY));
    stroke.even = e.shiftKey;
    board.draw(true);
    if (!stroke.finger || performance.now() - stroke.t > 300) store.writing?.(stroke.id, () => packed(made(outlined())));
  } else if (stroke) {
    for (const q of readings(e)) sample(q, e.pointerType);
    // Where the pen should be by the time this is on screen. Only one frame
    // ahead: a longer guess shows as a flicker on sharp corners.
    const ahead = (e.getPredictedEvents?.() ?? [])
      .filter((q) => q.timeStamp - e.timeStamp <= 16 && Math.hypot(q.clientX - e.clientX, q.clientY - e.clientY) < 20)
      .map((q) => ({ x: q.clientX, y: q.clientY }));
    stroke.ahead = ahead.length ? ahead : stroke.trace.guess(16);
    if (stroke.trace.kept.length > 5000) {
      // Minutes of shading without lifting: carry on as a new stroke.
      finish();
      begin(e, false);
    }
    board.draw(true);
    // A finger may yet turn out to be the first of two.
    if (!stroke.finger || performance.now() - stroke.t > 300) store.writing?.(stroke.id, () => packed(made(onBoard(stroke.trace.soFar()))));
  } else {
    for (const q of readings(e)) rubTo(board.toBoard(q.clientX, q.clientY));
    moveRing(e);
  }
}

function finish() {
  // A tap with a shape is no shape.
  if (stroke && !stroke.trace && Math.hypot(stroke.to[0] - stroke.from[0], stroke.to[1] - stroke.from[1]) * board.zoom < 5) return abandon();
  if (stroke) {
    const s = made(stroke.trace ? onBoard(stroke.trace.finish()) : outlined());
    stroke = null;
    board.settleLive(s);
    log([s], []);
  } else if (rub) {
    const { add, del, seen } = rub;
    rub = null;
    settle(seen);
    log([...add.values()], [...del.values()], true);
    look();
  }
  refreshHint();
}

/** It was not writing after all: a palm, or the first finger of a pinch. */
function abandon() {
  if (stroke) {
    store.dropped?.(stroke.id);
    stroke = null;
    board.dropLive();
  } else if (rub) {
    const { add, del, seen, told } = rub;
    rub = null;
    // Unless someone else has rubbed it out in the meantime.
    board.change([...del.values()].filter((s) => told || store.has(s.id)), [...add.values()]);
    settle(seen);
  }
  $('ring').hidden = true;
  refreshHint();
}

function rubTo(to) {
  const r = SIZES.eraser[prefs.size.eraser] / board.zoom;
  const from = rub.at;
  rub.at = to;
  const gone = [], left = [], busy = taken();
  for (const s of board.strokes) {
    if (s.kind === 'image') continue; // erase notes over a picture without losing it
    if (busy.has(s.id)) continue; // it is not where it was
    if (prefs.whole) {
      if (touched(s, from, to, r)) gone.push(s);
      continue;
    }
    const pieces = carve(s, from, to, r, 1 / board.zoom);
    if (!pieces) continue;
    gone.push(s);
    for (const P of pieces) left.push(makeStroke({ ...s, id: newId(), P }));
  }
  if (gone.length) {
    for (const s of gone) rub.add.delete(s.id) || rub.del.set(s.id, s);
    for (const s of left) rub.add.set(s.id, s);
    for (const s of [...gone, ...left]) rub.seen.add(s);
    rub.untold = true;
    board.change(left, gone);
  }
  // On a shared board, others see it go as it goes. A finger may yet turn out to
  // be the first of two.
  const now = performance.now();
  if (!rub.untold || now < rub.next) return;
  settle(rub.seen);
  Object.assign(rub, { next: now + 100, untold: false, told: true });
}

function moveRing(e) {
  const r = SIZES.eraser[prefs.size.eraser];
  const ring = $('ring');
  ring.hidden = false;
  ring.style.width = ring.style.height = `${r * 2}px`;
  ring.style.transform = `translate(${e.clientX - r}px, ${e.clientY - r}px)`;
}

/* ---------- typing ---------- */

let changing = null; // the words that were there before, if these are not new
let untold = false; // others have yet to see the latest letters
let told = 0; // when they last saw any

/** Start typing at a point on the board, or change words that are there already. */
function type([x, y], words = null) {
  if (words && taken().has(words.id)) return toast(THEIRS);
  if (!words && !board.onPaper([x, y])) return;
  changing = words;
  untold = !!words;
  board.hide(words?.id ?? null);
  if (words) {
    prefs.ink = words.color;
    if (SIZES.text.includes(words.w)) prefs.size.text = SIZES.text.indexOf(words.w);
    remember();
    editor.open({ ...words, id: newId() }, plain(words), letterAt(words, [x, y]));
  } else {
    const w = SIZES.text[prefs.size.text], q = Math.max(4, Math.round(16 * board.zoom));
    // On ruled paper, words stand on the nearest line.
    const gap = PITCH[board.paper], foot = baseline(w) + w * 0.12;
    y -= lineHeight(w) / 2;
    if (gap) y = Math.round((y + foot) / gap) * gap - foot;
    const right = Math.min(board.toBoard(innerWidth - 24, 0)[0], board.kind === 'notebook' ? PAGE.w - 24 : Infinity);
    if (board.kind === 'notebook') x = Math.max(24, Math.min(x, PAGE.w - 24 - 10 * w)); // room for a word or two before the edge
    const wide = Math.round(Math.min(40 * w, Math.max(10 * w, right - x)));
    editor.open(makeText({ id: newId(), color: prefs.ink, w, z: 0, q, x, y, wide, text: '' }), '', 0);
  }
  refreshTools();
  refreshButtons();
  refreshHint();
  tell();
}

/** Done: keep the words, if there are any. */
function stopTyping() {
  if (!editor.at) return;
  if (hold?.typing) hold = null; // it was being moved
  const { id } = editor.at, was = changing, old = was && board.byId.get(was.id);
  let now = editor.empty ? null : editor.read();
  if (now) {
    const [dx, dy] = board.land([now], 0, 0);
    if (dx || dy) now = makeText({ ...now, x: now.x + dx, y: now.y + dy });
  }
  if (now && was && ['w', 'color', 'x', 'y'].every((key) => now[key] === was[key]) && plain(now) === plain(was)) now = was;
  editor.close();
  board.hide(null);
  if (!now || now === was) store.dropped?.(id);
  if (now !== was) {
    const add = now ? [{ ...now, z: was?.z ?? board.top + 1 }] : [], del = old ? [old] : [];
    board.change(add, del);
    log(add, del);
  }
  board.draw(true);
  refreshButtons();
  refreshHint();
  look();
}

/** On a shared board, others see the words as they are typed. */
function tell() {
  if (!editor.at || editor.empty || (!untold && performance.now() - told < 5000)) return;
  if (!store.writing?.(editor.at.id, () => packed(editor.read()), changing?.id)) return;
  untold = false;
  told = performance.now();
}
setInterval(tell, 100);

function refreshWords() {
  editor.fit();
  editor.reveal();
  refreshButtons();
  untold = true;
  tell();
}

editor.box.addEventListener('input', () => {
  editor.typed();
  refreshWords();
});
editor.box.addEventListener('keydown', (e) => {
  if (e.isComposing) return; // these keys are about choosing a character
  const key = e.key.toLowerCase(), mod = e.metaKey || e.ctrlKey;
  if (key === 'escape' || (key === 'enter' && mod)) stopTyping();
  else if (key === 'z' && mod) {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
  }
});
// Undo from a menu, or from the iPad's own keyboard.
editor.box.addEventListener('beforeinput', (e) => {
  if (!e.inputType.startsWith('history')) return;
  e.preventDefault();
  e.inputType === 'historyUndo' ? undo() : redo();
});
editor.box.addEventListener('keyup', () => editor.reveal());
// The keyboard was put away. (Not if you only went to look at another window.)
editor.box.addEventListener('focusout', () => document.hasFocus() && stopTyping());
for (const type of ['resize', 'scroll']) window.visualViewport?.addEventListener(type, () => editor.reveal());

// Changing the size or colour, undoing or moving the board does not end it.
for (const el of [canvas, $('options'), $('undo'), $('redo')]) el.addEventListener('mousedown', (e) => editor.at && e.preventDefault());
// Safari only brings up the keyboard from inside a touch.
canvas.addEventListener('touchend', () => editor.at && editor.area.focus({ preventScroll: true }));

/* ---------- selecting and moving ---------- */

// With the Select tool, you draw a loop around things or tap one, then drag what is
// in the frame. Words can be dragged right away, and with the Text tool as well.
const THEIRS = 'Someone else is changing that.';
let loop = null; // the one being drawn: { pointer, finger, at, t }
let hold = null; // a press on something, or that may be about the board: { pointer, finger, at, load, typing, sizing, x, y, nx, ny, t, going, told }
const lifted = { type: 'pointerup' }; // as if the pencil or finger had been lifted

/** The ids of all that someone else is changing or moving. */
function taken() {
  const ids = new Set();
  for (const { over } of board.others.values()) for (const id of over) ids.add(id);
  for (const [who, { strokes }] of board.held) if (who !== ME) for (const { id } of strokes) ids.add(id);
  return ids;
}

/** Select these strokes and words, and nothing else. */
function select(strokes) {
  if (strokes.length || board.marked.size) board.mark(strokes);
}

/** Someone else has taken these. */
function unselect(ids) {
  if (!ids.some((id) => board.marked.has(id))) return;
  const theirs = new Set(ids);
  board.mark(board.selection.filter((s) => !theirs.has(s.id)));
}

board.onmark = () => {
  lasso.fit();
  refreshTools();
};

/** The Text or the Select tool comes down on the board. */
function press(e) {
  const { clientX: x, clientY: y } = e, at = board.toBoard(x, y), finger = e.pointerType === 'touch';
  const base = { pointer: e.pointerId, finger, at, t: performance.now() };
  const reach = finger ? 26 : e.pointerType === 'pen' ? 18 : 12, begun = { x, y, nx: x, ny: y, going: false, told: 0 };
  if (editor.grips(x, y, reach)) {
    const { x: left, y: top, w, wide } = editor.at;
    return void (hold = { ...base, ...begun, typing: { x: left, y: top, w, wide }, sizing: { from: [left, top] } });
  }
  if (kind() === 'select' && lasso.grips(x, y, reach)) {
    return void (hold = { ...base, ...begun, load: board.selection, sizing: { from: lasso.around, ...limits(board.selection, lasso.around) } });
  }
  const words = board.strokes.findLast(({ kind, id, box }) =>
    kind === 'text' && id !== board.hidden && at[0] > box[0] && at[0] < box[2] && at[1] > box[1] && at[1] < box[3]);
  const load = lasso.has(x, y) ? board.selection : words ? [words] : null;
  if (kind() === 'select' && !load && (!finger || fingerDraws())) {
    loop = base;
    return lasso.begin(x, y);
  }
  // The frame around words you are typing moves them too.
  const typing = !words && editor.near(x, y) && { x: editor.at.x, y: editor.at.y };
  hold = { ...base, ...begun, load, typing };
}

/** How much smaller or larger these can be made: still legible, and still on the page. */
function limits(strokes, [x0, y0, x1, y1]) {
  let least = 0, most = Infinity;
  for (const { kind, w, box } of strokes) {
    if (kind === 'image') {
      const edge = Math.max(box[2] - box[0], box[3] - box[1]);
      least = Math.max(least, 16 / edge);
      most = Math.min(most, 16000 / edge);
      continue;
    }
    least = Math.max(least, (kind === 'text' ? 6 : 0.3) / w);
    most = Math.min(most, 190 / w);
  }
  if (board.kind === 'notebook') {
    const foot = Math.floor(y0 / PAGE.step) * PAGE.step + PAGE.h;
    if (x1 <= PAGE.w) most = Math.min(most, (PAGE.w - x0) / (x1 - x0));
    if (y1 <= foot) most = Math.min(most, (foot - y0) / (y1 - y0));
  }
  return { least: Math.min(1, least), most: Math.max(1, most) };
}

/** How many times its size it should be, for its corner to be under the finger. */
function growth() {
  const [x, y] = board.toBoard(hold.nx, hold.ny), [ax, ay] = hold.sizing.from, [cx, cy] = [hold.at[0] - ax, hold.at[1] - ay];
  return Math.max(0.01, ((x - ax) * cx + (y - ay) * cy) / (cx * cx + cy * cy));
}

/** Returns false if this turns out to be about moving the board. */
function drag(e) {
  hold.nx = e.clientX;
  hold.ny = e.clientY;
  if (!hold.going) {
    if (Math.hypot(hold.nx - hold.x, hold.ny - hold.y) < (e.pointerType === 'mouse' ? 4 : 10)) return true;
    if (!hold.typing) {
      const busy = taken(), load = hold.load?.filter((s) => board.byId.has(s.id) && !busy.has(s.id));
      if (!load?.length) {
        const { load: meant } = hold;
        hold = null;
        if (!meant) return false;
        gesture = null;
        if (meant.some((s) => busy.has(s.id))) toast(THEIRS);
        return true;
      }
      stopTyping();
      if (kind() === 'select' && !load.every((s) => board.marked.has(s.id))) select(load);
      board.hold(ME, load);
    }
    hold.going = true;
    canvas.classList.add(hold.sizing ? 'size' : 'move');
  }
  carry();
  if (!creeping) creep();
  return true;
}

/** Close to the edge of the screen, the board comes along. */
let creeping = 0, crept = 0;
function creep(now) {
  const EDGE = 30, dt = now ? Math.min(40, now - crept) : 0;
  crept = now ?? performance.now();
  creeping = 0;
  if (!hold?.going) return;
  // Only the way you are going, so nothing slides when you pick something up there.
  const past = (at, start, low, high) => Math.max(-60, Math.min(60, at < start ? Math.min(0, at - low - EDGE) : Math.max(0, at - high + EDGE)));
  const dx = past(hold.nx, hold.x, 0, innerWidth), dy = past(hold.ny, hold.y, $('rail').offsetHeight, innerHeight);
  if (!dx && !dy) return;
  if (dt) board.pan(dx * dt * 0.018, dy * dt * 0.018);
  creeping = requestAnimationFrame(creep);
}

/** Keep what is being moved under the finger. */
function carry(last) {
  const [x, y] = board.toBoard(hold.nx, hold.ny), dx = x - hold.at[0], dy = y - hold.at[1];
  if (hold.typing) {
    if (hold.sizing) {
      const was = hold.typing, w = Math.round(Math.min(190, Math.max(8, was.w * growth())) * 10) / 10;
      const room = board.kind === 'notebook' ? Math.max(was.wide, PAGE.w - 24 - was.x) : Infinity;
      Object.assign(editor.at, { w, wide: Math.round(Math.min(room, (was.wide * w) / was.w)) });
      editor.fit();
    } else editor.move(hold.typing.x + dx, hold.typing.y + dy);
    untold = true;
    return tell();
  }
  const g = board.held.get(ME);
  if (!g) return; // someone rubbed it all out
  const whole = (v) => Math.round(v * board.k) / board.k; // pixels, so it stays as sharp as it was
  if (hold.sizing) {
    const { from: [ax, ay], least, most } = hold.sizing, f = Math.min(most, Math.max(least, growth()));
    board.carry(ME, ax * (1 - f), ay * (1 - f), f);
  } else board.carry(ME, whole(dx), whole(dy));
  lasso.place();
  if (store.moving?.(g.strokes.map((s) => s.id), g.x, g.y, g.f, last)) hold.told = performance.now();
}

/** The press is over. Without an event, it was something else after all. */
function letGo(e) {
  const { load, at, finger, t, going, typing, sizing } = hold, done = e?.type === 'pointerup', g = board.held.get(ME);
  gesture = null;
  if (going && !typing) {
    if (done && g && (g.x || g.y || g.f !== 1)) {
      carry(true);
      hold = null;
      const { strokes, f } = g, resized = f === 1 ? strokes : strokes.map((s) => scaled(s, f, ...sizing.from.slice(0, 2), s.id));
      const [x, y] = board.land(resized, ...(f === 1 ? [g.x, g.y] : [0, 0])), there = resized.map((s) => moved(s, x, y, newId()));
      board.change(there, strokes);
      if (kind() === 'select') select(there);
      log(there, strokes, true);
      save(there, strokes, true);
      look();
    } else {
      hold = null;
      board.release(ME);
      lasso.place();
      if (g) store.moving?.([], 0, 0, 1, true);
    }
    return;
  }
  hold = null;
  if (going) {
    if (!done) {
      Object.assign(editor.at, typing);
      editor.fit();
    }
    return editor.reveal();
  }
  if (sizing) return;
  // A hand that comes to rest on the glass is not a tap.
  if (!done || (finger && performance.now() - t > 500)) return;
  if (kind() === 'select') return select(load ?? nearest(at, e.pointerType));
  const wasTyping = !!editor.at, [words] = load ?? [];
  stopTyping();
  if (words && board.byId.has(words.id)) type(at, words); // nobody has rubbed them out meanwhile
  else if (!wasTyping) type(at);
}

/** What a tap is meant for, as a list of one, or of none. */
function nearest(at, pointer) {
  const reach = pointer === 'mouse' ? 6 : pointer === 'pen' ? 10 : 16, busy = taken();
  for (const r of [reach / 6, reach / 2, reach]) {
    const s = board.strokes.findLast((s) => !busy.has(s.id) && touched(s, at, at, r / board.zoom));
    if (s) return [s];
  }
  return [];
}

function loopTo(e) {
  for (const q of readings(e)) lasso.add(q.clientX, q.clientY);
  if (lasso.far > 8) select([]);
}

/** The loop is finished. Without an event, it was something else after all. */
function endLoop(e) {
  const { at, finger, t } = loop, { drawn, far } = lasso;
  loop = null;
  lasso.end();
  if (e?.type !== 'pointerup' || (finger && far <= 8 && performance.now() - t > 500)) return;
  const busy = taken(), found = far > 8 ? caught(board.strokes.filter((s) => !busy.has(s.id)), drawn) : [];
  select(found.length || far > 20 ? found : nearest(at, e.pointerType)); // a shaky tap is still a tap
}

// Others are told again now and then, in case they missed it or have just arrived.
setInterval(() => hold?.going && !hold.typing && performance.now() - hold.told > 3000 && carry(true), 500);

/* ---------- moving and zooming ---------- */

const fingers = new Map(); // every finger on the glass, palms included
let gesture = null;
let tap = null; // two fingers that landed together and have not moved: undo, if they lift soon
let grab = null; // moving the board with the mouse
let space = false;
let penUp = -Infinity;

const moving = () => [...fingers.values()].filter((f) => !f.palm);

function measure(list) {
  const n = list.length;
  const x = list.reduce((s, f) => s + f.x, 0) / n;
  const y = list.reduce((s, f) => s + f.y, 0) / n;
  return { n, x, y, spread: list.reduce((s, f) => s + Math.hypot(f.x - x, f.y - y), 0) / n };
}

function fingerDown(e) {
  // Anything that lands while the pencil is writing, or is far too wide to be a
  // fingertip, is the side of a hand.
  const busy = stroke ?? rub ?? loop ?? hold, palm = busy && !busy.finger;
  const wide = e.width > 85 && e.height > 85;
  const f = { id: e.pointerId, x: e.clientX, y: e.clientY, palm: palm || wide || performance.now() - penUp < 150 };
  Object.assign(f, { t: e.timeStamp, x0: f.x, y0: f.y, view: board.view });
  fingers.set(f.id, f);
  // A hand coming down can look like two fingertips too, but it brings more with it.
  const fresh = [...fingers.values()].filter((q) => !q.palm || f.t - q.t < 500);
  tap = fresh.length === 2 && !fresh.some((q) => q.palm) && f.t - fresh[0].t < 150 ? fresh : null;
  if (f.palm) return;

  const list = moving();
  // Late in a drag, a second finger leaves things where they are.
  if (hold) letGo(hold.going && performance.now() - hold.t > 300 && lifted);
  if (loop) endLoop();
  if (list.length === 1 && handles()) {
    press(e);
    if (loop) return;
  } else if (list.length === 1 && fingerDraws() && board.onPaper(board.toBoard(f.x, f.y))) return begin(e, kind() === 'eraser');
  if (stroke || rub) {
    // A second finger: most likely a pinch that began one finger at a time.
    if (performance.now() - (stroke ?? rub).t < 300) abandon();
    else finish();
  }
  gesture = { ...measure(list), from: board.view, t: performance.now(), going: false, zooming: false, trail: [] };
}

function fingerMove(e) {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  f.x = e.clientX;
  f.y = e.clientY;
  if (f.palm) return;
  if (Math.hypot(f.x - f.x0, f.y - f.y0) > 12) tap = null;
  if ((stroke ?? rub)?.pointer === f.id) return follow(e);
  if (loop?.pointer === f.id) return loopTo(e);
  if (hold?.pointer === f.id && drag(e)) return;
  if (!gesture) return;

  const now = measure(moving());
  const g = gesture;
  if (now.n !== g.n) return void Object.assign(g, now);
  if (!g.going) {
    if (Math.hypot(now.x - g.x, now.y - g.y) < 6 && Math.abs(now.spread - g.spread) < 6) return;
    g.going = true;
    Object.assign(g, now);
    return;
  }
  let factor = 1;
  if (now.n > 1 && now.spread > 0 && g.spread > 0) {
    // Two fingers never keep perfectly still, so ask for a real pinch first.
    if (!g.zooming && Math.abs(now.spread / g.spread - 1) > 0.07) {
      g.zooming = true;
      g.spread = now.spread;
    }
    if (g.zooming) {
      factor = now.spread / g.spread;
      g.spread = now.spread;
    }
  }
  // Pan and scale in one update. Both fingers can move before the next frame.
  board.zoomAt(now.x, now.y, factor, g.x - now.x, g.y - now.y);
  g.x = now.x;
  g.y = now.y;
  g.trail.push({ t: e.timeStamp, x: now.x, y: now.y });
  while (g.trail.length > 2 && e.timeStamp - g.trail[0].t > 80) g.trail.shift();
}

function fingerUp(e) {
  const f = fingers.get(e.pointerId);
  fingers.delete(e.pointerId);
  if (e.type === 'pointercancel') tap = null;
  if ((stroke ?? rub)?.pointer === e.pointerId) {
    if (e.type === 'pointercancel') abandon();
    else finish();
    $('ring').hidden = true;
    return;
  }
  if (loop?.pointer === e.pointerId) return endLoop(e);
  if (hold?.pointer === e.pointerId) return letGo(e);
  if (!f || f.palm || !gesture) return;
  const list = moving();
  if (list.length) {
    Object.assign(gesture, measure(list), { zooming: false, trail: [] });
    return;
  }
  const { trail, going } = gesture;
  gesture = null;
  if (tap && e.timeStamp - tap[0].t < 350) {
    board.view = tap[0].view; // in case they nudged it
    tap = null;
    undo();
    // Press the button too, so you can see what happened.
    $('undo').classList.add('pressed');
    setTimeout(() => $('undo').classList.remove('pressed'), 180);
    return;
  }
  const a = trail[0], b = trail.at(-1);
  if (Math.abs(board.zoom - 1) < 0.04 && board.zoom !== 1) board.zoomAt(innerWidth / 2, innerHeight / 2, 1 / board.zoom);
  else if (going && b && b.t > a.t && e.timeStamp - b.t < 60) board.coast((a.x - b.x) / (b.t - a.t), (a.y - b.y) / (b.t - a.t));
}

/** The pencil has touched down, so whatever fingers are resting are a palm. */
function ignoreFingers() {
  if ((stroke ?? rub)?.finger) abandon();
  if (hold) letGo();
  if (loop) endLoop();
  for (const f of fingers.values()) f.palm = true;
  if (gesture?.going && performance.now() - gesture.t < 700) board.view = gesture.from;
  gesture = tap = null;
}

/* ---------- pointer events ---------- */

canvas.addEventListener('pointerdown', (e) => {
  show(null);
  board.halt();
  fit = false;
  if (e.pointerType === 'touch') return fingerDown(e);
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {} // a very quick tap can be over already; the ink still counts
  if (e.pointerType === 'mouse' && (e.button === 1 || e.button === 2 || space)) {
    grab = { x: e.clientX, y: e.clientY };
    return;
  }
  const tail = e.button === 5 || (e.buttons & 32) !== 0; // the rubber end of some pens
  if (e.button !== 0 && !tail) return;
  if (e.pointerType === 'pen') {
    ignoreFingers();
    meetPencil();
  }
  if (stroke || rub) finish(); // its pen-up never arrived
  if (hold) letGo();
  if (loop) endLoop();
  if (!handles() && !board.onPaper(board.toBoard(e.clientX, e.clientY))) grab = { x: e.clientX, y: e.clientY }; // the desk
  else if (handles() && !tail) press(e);
  else begin(e, tail || kind() === 'eraser');
});

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return fingerMove(e);
  if (grab) {
    board.pan(grab.x - e.clientX, grab.y - e.clientY);
    grab = { x: e.clientX, y: e.clientY };
  } else if (hold?.pointer === e.pointerId) {
    if (!drag(e)) grab = { x: e.clientX, y: e.clientY };
  } else if (loop?.pointer === e.pointerId) loopTo(e);
  else if ((stroke ?? rub)?.pointer === e.pointerId) follow(e);
  // Hovering.
  else if (kind() === 'eraser') moveRing(e);
  else {
    const { clientX: x, clientY: y } = e, size = editor.grips(x, y, 12) || lasso.grips(x, y, 12);
    canvas.classList.toggle('size', size);
    canvas.classList.toggle('move', !size && (lasso.has(x, y) || editor.near(x, y)));
  }
});

for (const type of ['pointerup', 'pointercancel']) {
  canvas.addEventListener(type, (e) => {
    if (e.pointerType === 'touch') return fingerUp(e);
    if (e.pointerType === 'pen') penUp = performance.now();
    if (grab) grab = null;
    else if (hold?.pointer === e.pointerId) letGo(e);
    else if (loop?.pointer === e.pointerId) endLoop(e);
    else if ((stroke ?? rub)?.pointer === e.pointerId) {
      if (stroke?.trace && type === 'pointerup') sample(e);
      finish(); // even if cancelled: never throw away something written
    }
    if (e.pointerType === 'pen') $('ring').hidden = true;
  });
}
canvas.addEventListener('pointerleave', () => !rub && ($('ring').hidden = true));
// If the system swallows a pen-up, keep the ink rather than wait for it forever.
canvas.addEventListener('lostpointercapture', (e) => {
  if (e.pointerType === 'touch') return;
  if ((stroke ?? rub)?.pointer === e.pointerId) finish();
  if (hold?.pointer === e.pointerId) letGo(hold.going && lifted);
  if (loop?.pointer === e.pointerId) endLoop(lifted);
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// Safari on iPad delays or drops the start of quick strokes unless touches are
// claimed like this (it is waiting to see if you are scrolling or using Scribble).
for (const type of ['touchstart', 'touchmove']) canvas.addEventListener(type, (e) => e.preventDefault(), { passive: false });

// Trackpad and mouse wheel.
for (const el of [canvas, editor.box]) {
  el.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (stroke || rub || loop) return;
      board.halt();
      fit = false;
      const unit = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) {
        const d = Math.max(-40, Math.min(40, e.deltaY * unit));
        board.zoomAt(e.clientX, e.clientY, Math.exp(-d * 0.01));
      } else board.pan(e.deltaX * unit, e.deltaY * unit);
    },
    { passive: false },
  );
}

// Safari sends trackpad pinches as its own events.
let pinch = 1;
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  addEventListener(
    type,
    (e) => {
      e.preventDefault();
      if (type === 'gesturestart') pinch = 1;
      if ($('pages').open || type !== 'gesturechange' || fingers.size || stroke || rub || loop) return;
      board.zoomAt(e.clientX, e.clientY, e.scale / pinch);
      pinch = e.scale;
    },
    { passive: false },
  );
}

/* ---------- copying selections and pasting pictures ---------- */

// Keep the same editable strokes as a save. The plain text is useful in other
// apps, and the HTML carries the drawing between tabs without a clipboard prompt.
let copied = null;
const CLIP_LABEL = 'Revision boards selection';
const editing = (e) => e.target.closest?.('input, textarea, [contenteditable]');

function copySelection(data) {
  if (!store || !board.marked.size || hold?.going || editor.at) return;
  const strokes = board.selection;
  const payload = JSON.stringify(strokes.map(pack));
  const text = strokes.every((s) => s.kind === 'text') ? strokes.map(plain).join('\n') : CLIP_LABEL;
  const span = document.createElement('span');
  span.dataset.revisionBoards = encodeURIComponent(payload);
  span.textContent = text;
  copied = { payload, board: store.id, box: board.bounds(strokes) };
  if (data) {
    data.setData('text/plain', text);
    data.setData('text/html', span.outerHTML);
  } else if (navigator.clipboard?.write && window.ClipboardItem) {
    // The on-screen Paste button also works if clipboard access is denied.
    const item = new ClipboardItem({
      'text/plain': new Blob([text], { type: 'text/plain' }),
      'text/html': new Blob([span.outerHTML], { type: 'text/html' }),
    });
    navigator.clipboard.write([item]).catch(() => {});
  }
  refreshTools();
}

addEventListener('copy', (e) => {
  if (!store || !board.marked.size || hold?.going || editor.at || e.defaultPrevented || editing(e) || !e.clipboardData) return;
  e.preventDefault();
  copySelection(e.clipboardData);
});

function pasteSelection(payload) {
  if (!store || !payload) return;
  if (stroke || rub || loop || hold?.going || editor.at) return toast('Finish editing, then paste again.');
  let strokes;
  try {
    const items = JSON.parse(payload);
    if (!Array.isArray(items) || !items.length) throw new Error();
    strokes = items.map((d) => {
      if (!Array.isArray(d) || !d.slice(0, 5).every(Number.isFinite) || d[4] > 1e6) throw new Error();
      const s = unpack(newId(), d);
      if (!s || !s.box.every(Number.isFinite)) throw new Error();
      return s;
    });
  } catch {
    return toast('Couldn’t paste that selection.');
  }

  // Leave a copy next to the original, or in the middle of the visible paper
  // when pasting on another board or after scrolling away from the original.
  board.halt();
  fit = false;
  let [x0, y0, x1, y1] = board.bounds(strokes);
  if (board.kind === 'notebook') {
    const f = Math.min(1, (PAGE.w - 24) / (x1 - x0), (PAGE.h - 24) / (y1 - y0));
    if (f < 1) {
      strokes = strokes.map((s) => scaled(s, f, x0, y0, s.id));
      if (strokes.some((s) => s.w === 0)) return toast('Select a smaller area to fit on a page.');
      [x0, y0, x1, y1] = board.bounds(strokes);
    }
  }
  const [left, top, right, bottom] = board.imageBox(1, 1);
  let x = (left + right) / 2, y = (top + bottom) / 2;
  if (copied?.payload === payload && copied.board === store.id) {
    const [a, b, c, d] = copied.box, offset = 24 / board.zoom;
    const nx = (a + c) / 2 + offset, ny = (b + d) / 2 + offset;
    const [px, py] = board.fromBoard(nx, ny);
    if (px < innerWidth && px > 0 && py < innerHeight && py > board.head && board.onPaper([nx, ny])) {
      x = nx;
      y = ny;
    }
  }
  const [dx, dy] = board.land(strokes, x - (x0 + x1) / 2, y - (y0 + y1) / 2);
  const z = board.top;
  const add = strokes.map((s, i) => ({ ...moved(s, dx, dy, s.id), z: z + i + 1 }));
  copied = { payload, board: store.id, box: board.bounds(add) };
  insert(add);
}

function insert(add) {
  show(null);
  pick('select');
  board.change(add, []);
  log(add, []);
  select(add);
  refreshHint();
  look();
}

const imageType = (type) => /^image\/(png|jpeg|webp|gif|bmp|avif)$/i.test(type);

addEventListener('paste', (e) => {
  if ($('pages').open || !store || e.defaultPrevented || editing(e)) return;
  const data = e.clipboardData;
  if (!data) return;
  const file = Array.from(data.files).find((f) => imageType(f.type))
    ?? Array.from(data.items).find((item) => item.kind === 'file' && imageType(item.type))?.getAsFile();
  const clip = data.getData('text/html').match(/data-revision-boards="([^"]+)"/);
  if (clip) {
    e.preventDefault();
    try {
      pasteSelection(decodeURIComponent(clip[1]));
    } catch {
      toast('Couldn’t paste that selection.');
    }
  } else if (file) {
    e.preventDefault();
    pasteImage(file);
  } else if (copied && data.getData('text/plain') === CLIP_LABEL) {
    // Some browsers strip custom HTML attributes.
    e.preventDefault();
    pasteSelection(copied.payload);
  }
});

// A touch screen may have no keyboard to bring up Paste.
if (navigator.clipboard?.read) {
  $('paste').hidden = false;
  $('paste').addEventListener('click', async () => {
    const here = store;
    show(null);
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find(imageType);
        if (!type) continue;
        const file = await item.getType(type);
        if (store === here) pasteImage(file);
        return;
      }
      if (store === here) toast('Copy an image first.');
    } catch {
      if (store === here) toast('Allow clipboard access or use the paste shortcut.');
    }
  });
}

async function pasteImage(file) {
  const here = store;
  let asset;
  try {
    asset = await readImage(file);
  } catch {
    if (store === here) toast('Couldn’t open that image. Try a screenshot.');
    return;
  }
  if (store !== here) return;
  if (stroke || rub || loop || hold?.going || editor.at) return toast('Finish editing, then paste again.');
  board.halt();
  fit = false;

  const box = board.imageBox(asset.image.naturalWidth, asset.image.naturalHeight);
  const q = Math.max(4, Math.round(16 * board.zoom));
  const picture = { id: newId(), kind: 'image', asset, box, q, z: board.top + 1, P: [] };
  insert([picture]);
}

/* ---------- keyboard ---------- */

addEventListener('keydown', (e) => {
  if (!store || e.target.closest?.('input, textarea')) return;
  const key = e.key.toLowerCase();
  if ($('delete-page').open || ($('pages').open && !((e.metaKey || e.ctrlKey) && (key === 'z' || key === 'y')))) return;
  if (e.metaKey || e.ctrlKey) {
    if (key === 'z') e.shiftKey ? redo() : undo();
    else if (key === 'y') redo();
    else if (key === '0') plainSize();
    else return;
    e.preventDefault();
    return;
  }
  if (key === 'escape') {
    show(null);
    if (hold) letGo();
    else if (loop) endLoop();
    else select([]);
  } else if (e.altKey) return;
  else if ((key === 'backspace' || key === 'delete') && board.marked.size && !hold?.going) remove(board.selection);
  else if (key === ' ' && !e.target.closest('button')) {
    space = true;
    canvas.classList.add('grab');
  } else if (key >= '1' && key <= '5') pick(+key - 1);
  else if (key === 'p') pick(prefs.pen);
  else if (SHAPES[key]) {
    prefs.shape = SHAPES[key][0];
    pick('shape');
  }
  else if (key === 'h') pick('hl');
  else if (key === 't') pick('text');
  else if (key === 'e') pick('eraser');
  else if (key === 's') pick('select');
  else return;
  if (key !== 'escape') e.preventDefault();
});
addEventListener('keyup', (e) => {
  if (e.key !== ' ') return;
  space = false;
  canvas.classList.remove('grab');
});
addEventListener('blur', () => {
  space = false;
  canvas.classList.remove('grab');
});

/* ---------- pens ---------- */

const BALLPOINT = `
  <path d="M17 0H29V60L24.6 78V84L23 86.5L21.4 84V78L17 60Z" transform="translate(3 4)" opacity=".16"/>
  <path d="M17 0H29V60H17Z" fill="var(--c)"/>
  <path d="M18.8 0H20.8V60H18.8Z" fill="#fff" opacity=".4"/>
  <path d="M25.6 0H29V60H25.6Z" opacity=".2"/>
  <path d="M17 42H29M17 46H29M17 50H29M17 54H29" stroke="#000" stroke-width="1.2" opacity=".2"/>
  <path d="M17 60H29L24.8 78H21.2Z" fill="#e4e7e9" stroke="#949ca1" stroke-width=".7"/>
  <path d="M25.6 60H29L24.8 78H23.6Z" opacity=".16"/>
  <path d="M21.6 78H24.4V83H21.6Z" fill="#949ca1"/>
  <circle cx="23" cy="84.2" r="1.5" fill="var(--c)"/>`;

const HIGHLIGHTER = `
  <path d="M12 0H34V54L29 63V71H28.5V85L18 79V71H17V63L12 54Z" transform="translate(3 4)" opacity=".16"/>
  <path d="M12 0H34V54H12Z" fill="var(--c)"/>
  <path d="M12 30H34V44H12Z" fill="#23282b"/>
  <path d="M15 0H18V54H15Z" fill="#fff" opacity=".45"/>
  <path d="M28 0H34V54H28Z" opacity=".15"/>
  <path d="M12 54H34L29 63V71H17V63Z" fill="#30373a"/>
  <path d="M27 54H34L29 63V71H25V63Z" opacity=".3"/>
  <path d="M18 71H28.5V85L18 79Z" fill="var(--c)"/>
  <path d="M25.5 71H28.5V85L25.5 83.3Z" opacity=".18"/>`;

const ERASER = `
  <path d="M5 0H41V82Q41 84 39 84H7Q5 84 5 82Z" transform="translate(3 4)" opacity=".15"/>
  <g class="on-white">
    <path d="M6 0H40V68H6Z" fill="#2c3338"/>
    <path d="M6 40H40V50H6Z" fill="#fff" opacity=".9"/>
    <path d="M9 0H12V68H9Z" fill="#fff" opacity=".22"/>
    <path d="M33 0H40V68H33Z" opacity=".28"/>
    <path d="M5 68H41V82Q41 84 39 84H7Q5 84 5 82Z" fill="#9aa3a8"/>
  </g>
  <g class="on-black">
    <path d="M6 0H40V68H6Z" fill="#c0905a"/>
    <path d="M9 0H12V68H9Z" fill="#fff" opacity=".25"/>
    <path d="M33 0H40V68H33Z" opacity=".18"/>
    <path d="M5 68H41V82Q41 84 39 84H7Q5 84 5 82Z" fill="#e4ddcf"/>
  </g>
  <path d="M11 69V84M17 69V84M23 69V84M29 69V84M35 69V84" stroke="#000" stroke-width="1" opacity=".18"/>`;

// A paper label, tied to the rail.
const TEXT = `
  <path d="M9 34L15 28H31L37 34V82Q37 84 35 84H11Q9 84 9 82Z" transform="translate(3 4)" opacity=".16"/>
  <path d="M23 0V36" stroke="#8a7a5c" stroke-width="1.6"/>
  <g class="on-white"><path d="M9 34L15 28H31L37 34V82Q37 84 35 84H11Q9 84 9 82Z" fill="#fffaf0" stroke="#b5aa93" stroke-width=".9"/></g>
  <g class="on-black"><path d="M9 34L15 28H31L37 34V82Q37 84 35 84H11Q9 84 9 82Z" fill="#33403b" stroke="#7d8d86" stroke-width=".9"/></g>
  <circle cx="23" cy="36" r="2.4" fill="#8a7a5c"/>
  <path d="M15.5 60V56.5H30.5V60M23 56.5V75M19.5 75H26.5" fill="none" stroke="var(--c)" stroke-width="3" stroke-linejoin="round"/>`;

// A drawing template, with shapes cut out of it.
const STENCIL = `
  <path d="M6 0H40V80Q40 84 36 84H10Q6 84 6 80Z" transform="translate(3 4)" opacity=".15"/>
  <g class="on-white"><path d="M6 0H40V80Q40 84 36 84H10Q6 84 6 80Z" fill="#cfe3e6" stroke="#7fa0a5" stroke-width=".9"/></g>
  <g class="on-black"><path d="M6 0H40V80Q40 84 36 84H10Q6 84 6 80Z" fill="#3b5357" stroke="#7fa0a5" stroke-width=".9"/></g>
  <g fill="none" stroke="var(--c)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="16" cy="64" r="5"/><path d="M25.5 59H35.5V69H25.5ZM12 77.5H34"/>
  </g>`;

// key: [name, what it is called, icon]
const SHAPES = {
  l: ['line', 'Line', 'M5 19 19 5'],
  a: ['arrow', 'Arrow', 'M5 19 19 5M10 5h9v9'],
  r: ['box', 'Rectangle', 'M4 6h16v12H4z'],
  o: ['oval', 'Ellipse', 'M3 12a9 6.5 0 1 0 18 0a9 6.5 0 1 0-18 0'],
};

const PENS = { white: ['Black', 'Blue', 'Red', 'Green', 'Purple'], black: ['White', 'Blue', 'Red', 'Green', 'Purple'] };
const HUES = ['Yellow', 'Green', 'Pink', 'Blue'];

// A loop of cord.
const LASSO = `
  <path d="M23 0V56M23 56C8 56 6 84 23 84S38 56 23 56" transform="translate(3 4)" fill="none" stroke="#000" stroke-width="3.6" opacity=".16"/>
  <path d="M23 0V56M23 56C8 56 6 84 23 84S38 56 23 56" fill="none" stroke="var(--c)" stroke-width="3.6"/>
  <path d="M23 0V56M23 56C8 56 6 84 23 84S38 56 23 56" fill="none" stroke="#fff" stroke-width="1.6" stroke-dasharray="2.4 3.2" opacity=".5"/>
  <circle cx="23" cy="56" r="4" fill="var(--c)"/>`;

const OTHERS = { hl: ['Highlighter', HIGHLIGHTER], shape: ['Shapes', STENCIL], text: ['Text', TEXT], eraser: ['Eraser', ERASER], select: ['Select', LASSO] };

$('tools').innerHTML = [0, 1, 2, 3, 4, ...Object.keys(OTHERS)]
  .map((t) => `<button data-tool="${t}"><svg viewBox="0 0 46 92" aria-hidden="true">${OTHERS[t]?.[1] ?? BALLPOINT}</svg></button>`)
  .join('');

$('tools').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) pick(b.dataset.tool.length > 1 ? b.dataset.tool : +b.dataset.tool);
});

function pick(tool) {
  if (stroke || rub || loop || hold?.going) return;
  if (hold) letGo(); // a hand resting on the glass, say
  stopTyping();
  select([]);
  prefs.tool = tool;
  if (typeof tool === 'number') prefs.pen = tool;
  remember();
  refreshTools();
  refreshHint();
}

$('options').addEventListener('click', (e) => {
  if (e.target.closest('[data-copy]')) return copySelection();
  if (e.target.closest('[data-paste]')) return pasteSelection(copied?.payload);
  if (e.target.closest('[data-delete]') && !hold?.going) return remove(board.selection);
  const { size, hue, ink, whole, shape } = e.target.closest('button')?.dataset ?? {};
  if (size) prefs.size[sort()] = +size;
  if (shape) prefs.shape = shape;
  if (hue) prefs.hl = +hue;
  if (ink) prefs.ink = +ink;
  if (whole) prefs.whole = whole === 'yes';
  remember();
  refreshTools();
  if (!editor.at) return;
  if (size) editor.at.w = SIZES.text[size];
  if (ink) editor.at.color = +ink;
  editor.fit();
  untold = true;
});

function refreshTools() {
  const look = SURFACES[board.surface];
  const k = sort();
  const press = (on) => `aria-pressed="${on}"`;
  for (const b of $('tools').children) {
    const t = b.dataset.tool;
    const name = OTHERS[t]?.[0] ?? `${PENS[board.surface][t]} ballpoint`;
    b.style.setProperty('--c', t === 'hl' ? look.hl[prefs.hl] : t === 'select' ? '#a9834f' : look.ink[t === 'text' ? prefs.ink : t === 'shape' ? prefs.pen : t] ?? '');
    b.setAttribute('aria-pressed', String(prefs.tool) === t);
    b.setAttribute('aria-label', name);
    b.title = name;
  }
  const marks = { pen: [5, 9, 14, 3], hl: [9, 14, 20], eraser: [9, 14, 20], text: [15, 20, 27] }[k] ?? [];
  const mark = (d) => (k === 'text' ? `<b style="font-size:${d}px">A</b>` : `<i style="width:${d}px;height:${d}px"></i>`);
  const names = k === 'text' ? ['Small', 'Medium', 'Large'] : ['Thin', 'Medium', 'Thick', 'Extra thin'];
  let html = (ORDER[k] ?? marks.map((_, i) => i)).map((i) => `<button data-size="${i}" ${press(prefs.size[k] === i)} aria-label="${names[i]}">${mark(marks[i])}</button>`).join('');
  const colours = { hl: ['hue', prefs.hl, look.hl, HUES], text: ['ink', prefs.ink, look.ink, PENS[board.surface]] }[k];
  if (colours) {
    const [what, chosen, all, called] = colours;
    html += '<span class="gap"></span>' + all
      .map((c, i) => `<button class="hue" data-${what}="${i}" ${press(chosen === i)} aria-label="${called[i]}"><i style="background:${c}"></i></button>`)
      .join('');
  }
  if (kind() === 'shape') {
    html = Object.values(SHAPES)
      .map(([name, called, d]) => `<button data-shape="${name}" ${press(prefs.shape === name)} aria-label="${called}" title="${called}"><svg viewBox="0 0 24 24"><path d="${d}"/></svg></button>`)
      .join('') + '<span class="gap"></span>' + html;
  }
  if (k === 'eraser') {
    html += `<span class="gap"></span>
      <button class="word" data-whole="yes" ${press(prefs.whole)}>Whole stroke</button>
      <button class="word" data-whole="no" ${press(!prefs.whole)}>Precise</button>`;
  }
  if (k === 'select') {
    const tap = navigator.maxTouchPoints > 1 ? 'tap' : 'click';
    const action = (name, path) =>
      `<button class="word action" data-${name.toLowerCase()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>${name}</button>`;
    html = board.marked.size ? '<span class="move-tip">Drag to move or resize</span>' : `<span>Circle or ${tap} to select</span>`;
    if (board.marked.size) html += action('Copy', 'M6 16H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1M10 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z');
    if (copied) html += action('Paste', 'M8 5H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M8 3h8v4H8zM8 12h8M8 16h6');
    if (board.marked.size) html += action('Delete', 'M3 6h18M9 6V3h6v3M5 6l1 14h12l1-14M10 10v6m4-6v6');
  }
  $('options').innerHTML = html;
  canvas.classList.toggle('rub', k === 'eraser');
  canvas.classList.toggle('type', k === 'text');
  canvas.classList.remove('move', 'size');
  if (k !== 'eraser') $('ring').hidden = true;
}

/** The first time a pencil is used, fingers stop drawing and start moving the board. */
function meetPencil() {
  if (prefs.pencil) return;
  prefs.pencil = true;
  remember();
  refreshMenu();
  if (prefs.finger === null && navigator.maxTouchPoints > 1) toast('Pencil found. Your fingers now move the board.');
}

/* ---------- rail buttons and menu ---------- */

$('undo').addEventListener('click', undo);
$('redo').addEventListener('click', redo);
$('zoom').addEventListener('click', plainSize);
$('find').addEventListener('click', () => board.glide(board.overview()));
/** Back to 100%, or as wide as the page. */
function plainSize() {
  const { y } = board.view;
  board.glide(board.kind === 'notebook' ? { ...board.pageView(), y } : { ...board.view, zoom: 1 });
}
$('open').addEventListener('click', () => show($('menu').hidden ? 'menu' : null));

function refreshButtons() {
  $('page-undo').disabled = $('undo').disabled = !past.length && !editor.at;
  $('page-redo').disabled = $('redo').disabled = !future.length && !editor.future.length;
  $('clear').disabled = !board.strokes.length;
  $('copy-image').disabled = $('image').disabled = $('pdf').disabled = making || (!board.strokes.length && !board.order.slots.length);
}

const PANELS = { menu: 'open', sharing: 'invite' }; // and the button for each

/** Open one of the panels under the rail. With null, close whichever is open. */
function show(panel) {
  if (panel) stopTyping();
  $('choices').hidePopover();
  for (const [id, button] of Object.entries(PANELS)) {
    const open = id === panel;
    if ($(id).hidden === !open) continue;
    if (id === 'menu') open ? refreshMenu() : rename();
    $(id).hidden = !open;
    $(button).setAttribute('aria-expanded', open);
  }
}

function refreshMenu() {
  for (const b of $('papers').children) b.setAttribute('aria-pressed', b.dataset.paper === prefs.paper);
  for (const b of $('surfaces').children) b.setAttribute('aria-pressed', b.dataset.surface === board.surface);
  $('finger').setAttribute('aria-checked', fingerDraws());
  $('finger').querySelector('small').textContent = fingerDraws() ? 'Two fingers move the board' : 'One finger moves the board';
}

$('papers').addEventListener('click', (e) => choose({ paper: e.target.closest('button')?.dataset.paper }));
$('surfaces').addEventListener('click', (e) => choose({ surface: e.target.closest('button')?.dataset.surface }));

function choose(change) {
  if (!Object.values(change)[0]) return;
  Object.assign(prefs, change);
  remember();
  // On a shared board the paper is everyone's; white or black is up to you.
  if (change.paper) store.setSettings({ paper: prefs.paper });
  dress();
}

/** Apply the chosen paper and board. */
function dress() {
  const theme = root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  board.paper = ['squared', 'lined', 'dotted', 'plain'].includes(prefs.paper) ? prefs.paper : 'squared';
  board.surface = SURFACES[prefs.surface] ? prefs.surface : theme === 'dark' ? 'black' : 'white';
  root.dataset.board = board.surface;
  board.refresh();
  refreshTools();
  refreshMenu();
  if (editor.at) editor.fit();
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', dress);
new MutationObserver(dress).observe(root, { attributeFilter: ['data-theme'] });

$('finger').addEventListener('click', () => {
  prefs.finger = !fingerDraws();
  remember();
  refreshMenu();
  refreshHint();
});

/** Take these off the board. */
function remove(strokes) {
  board.change([], strokes);
  log([], strokes);
  look();
  refreshHint();
}

$('clear').addEventListener('click', () => {
  show(null);
  if (!board.strokes.length) return;
  remove([...board.strokes]);
  toast('Cleared.', 'Undo', undo);
});

/* ---------- signing in ---------- */

let sentTo = ''; // where the code went
let again = 0; // when another may be sent

function signIn(why = '') {
  arrive('login');
  document.title = TITLE;
  $('setup').hidden = ready;
  $('ways').hidden = !ready;
  $('google').hidden = !cloud.signIn.includes('google');
  $('email').hidden = !cloud.signIn.includes('email');
  $('or').hidden = cloud.signIn.length < 2;
  step2(false);
  trouble(why);
}

function step2(on) {
  $('ways').classList.toggle('sent', on);
  $('digits').value = '';
  if (on) $('digits').focus();
  $('sentto').textContent = sentTo;
}
const trouble = (text = '') => ($('trouble').textContent = text);

/** Do this with the buttons off, and say so if it goes wrong. */
async function trying(act) {
  trouble();
  for (const b of $('login').querySelectorAll('button')) b.disabled = true;
  try {
    await act();
  } catch (e) {
    trouble(
      navigator.onLine === false ? 'You’re offline. Connect to the internet, then try again.'
      : /over_.*rate_limit|over_request/.test(e.code) || e.status === 429 ? 'Too many codes for now. Wait a minute, then try again.'
      : /otp_expired|otp_disabled/.test(e.code) ? 'That code is wrong or too old. Check it, or send a new one.'
      : /validation_failed|email_address/.test(e.code) ? 'That doesn’t look like an email address we can send to.'
      : 'That didn’t work. Try again in a moment.');
  }
  for (const b of $('login').querySelectorAll('button')) b.disabled = false;
}

$('google').addEventListener('click', () => trying(async () => {
  sessionStorage.setItem('to', location.hash); // a friend's link, to carry on to
  await withGoogle();
}));
$('email').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!$('ways').classList.contains('sent')) sendIt($('address').value.trim().toLowerCase());
  else enterDigits();
});
function sendIt(to) {
  if (!/^\S+@\S+\.\S+$/.test(to)) return trouble('Type your email address first.');
  if (to === sentTo && Date.now() < again) return step2(true); // they have one already
  return trying(async () => {
    await sendCode(to);
    sentTo = to;
    again = Date.now() + 60000;
    step2(true);
  });
}
const enterDigits = () => trying(async () => {
  const digits = $('digits').value.replace(/\D/g, '');
  if (digits.length < 6) return trouble('The code has six digits.');
  welcome(await withCode(sentTo, digits));
});
$('digits').addEventListener('input', () => $('digits').value.replace(/\D/g, '').length === 6 && !$('email').querySelector('.main').disabled && enterDigits());
$('resend').addEventListener('click', () => {
  const wait = Math.ceil((again - Date.now()) / 1000);
  if (wait > 0) return trouble(`You can send another in ${wait} seconds.`);
  sendIt(sentTo);
});
$('other').addEventListener('click', () => {
  step2(false);
  trouble();
  $('address').focus();
});

$('person').addEventListener('click', () => menu($('person'), [['Sign out', leaveAccount, false, me.email]]));

async function leaveAccount() {
  await putAway();
  for (const id of shelf.waiting()) Live.deliver(id, shelf);
  for (let i = 0; i < 20 && shelf.waiting().length; i++) await new Promise((ok) => setTimeout(ok, 150));
  if (shelf.waiting().length && !confirm('Some of your writing is only on this device, because it couldn’t be saved online. Sign out and lose it?')) return;
  const { id } = me;
  me = null; // so that nobody minds the session ending
  await signOut();
  await shelf.burn();
  localStorage.removeItem(`library-${id}`);
  Object.assign(prefs, { person: null, board: null, code: null, view: null });
  remember();
  location.replace(location.pathname);
}

/* ---------- boards ---------- */

/** Go where the address says: to a board, by its id or its code, or home. */
function visit() {
  const to = location.hash.slice(1);
  if (store && (to === store.id || to === prefs.code)) return;
  if (!to || to[0] === '/') return goHome(to.slice(1) || null);
  if (isBoardId(to)) return openBoard(to);
  if (to === prefs.code && prefs.board) return openBoard(prefs.board);
  goHome(null);
  $('enter').value = to;
  join(true);
}
addEventListener('hashchange', () => me && visit());

/** Show the board, the home page or the sign-in page. */
function arrive(at) {
  root.dataset.at = at;
  $('home').hidden = at !== 'home';
  $('login').hidden = at !== 'login';
  if (library) library.shown = at === 'home';
  $('enter').value = '';
  $('enter').blur();
  problem('');
  hideToast();
  waitFor(null);
}

/** Put this in the address bar. */
function address(to, instead) {
  if (to === location.hash.slice(1)) return;
  // On a computer, Back then leads to where you were. An iPad also goes back when
  // you swipe in from its edge, and writing there can look just like that.
  const how = instead || matchMedia('(pointer: coarse)').matches ? 'replaceState' : 'pushState';
  history[how](null, '', to ? `#${to}` : location.pathname);
}

/** A whiteboard, or a notebook. */
function become(kind) {
  if (kind !== board.kind) {
    board.setKind(kind);
    if (fit) board.view = board.overview() ?? firstView();
  }
  const book = kind === 'notebook';
  $('view-pages').hidden = $('leaf').hidden = !book;
  $('clear').textContent = book ? 'Clear every page' : 'Clear the board';
  $('copy-image').textContent = book ? 'Copy this page as image' : 'Copy as image';
  $('image').textContent = book ? 'Export this page as image' : 'Export as image';
  $('name').placeholder = book ? 'Name this notebook' : 'Name this board';
  $('sharing').querySelector('h2').textContent = book ? 'Share this notebook' : 'Share this board';
  $('zoom').title = book ? 'Fit the page' : 'Back to 100%';
  board.onview();
  refreshHint();
}
const firstView = () => (board.kind === 'notebook' ? board.pageView() : { zoom: 1, x: innerWidth / 2, y: innerHeight / 2 });

function openBoard(id, settings) {
  putAway();
  if (settings && /select|eraser/.test(prefs.tool)) prefs.tool = 0; // there is nothing on a new board for these
  const last = prefs.board === id ? prefs : null; // it was open when the page was left
  const about = shelf.about(id);
  if (about?.trashed) return goHome('trash');
  const view = last?.view ?? about?.view ?? null;
  const code = last?.code ?? about?.code ?? null;
  Object.assign(prefs, { board: id, code, view });
  if (settings) prefs.paper = settings.paper;
  remember();
  address(code ?? id, location.hash.slice(1) === id);
  arrive('board');
  fit = !view && !settings;
  altered = false;
  become(settings?.kind ?? about?.kind ?? 'board');
  board.view = view ?? firstView();
  dress();
  call(about?.name);
  waitToOpen();
  refreshTools();
  badge();
  const here = (store = new Live(id, shelf, on, settings));
  shelf.ready.then(() => {
    const kept = shelf.about(id);
    if (!kept || store !== here) return;
    if (kept.kind) become(kept.kind);
    if (kept.code) known(kept.code);
    if (!fit || !kept.view) return;
    fit = false;
    prefs.view = kept.view;
    board.view = kept.view;
  });
  store.open();
  refreshButtons();
}

function putAway() {
  if (!store) return;
  pages.close();
  show(null);
  stopTyping();
  if (stroke || rub) finish();
  if (hold) letGo();
  if (loop) endLoop();
  seen();
  keepPreview();
  const kept = store.close();
  store = null;
  for (const ghost of [...ghosts.keys()]) on.writing(ghost, null);
  for (const who of [...movers.keys()]) on.moving(who, [], 0, 0);
  past.length = future.length = 0;
  board.reset();
  return kept;
}

/** Show what the open board is called. */
function call(value = '') {
  name = value;
  document.title = name || TITLE;
  if (!typed) $('name').value = name;
}

let typed = false; // a new name, not yet taken
$('name').addEventListener('input', () => (typed = true));
$('name').addEventListener('change', rename);
$('name').addEventListener('keydown', (e) => /^(Enter|Escape)$/.test(e.key) && show(null));
// iPadOS moves the page to clear the keyboard.
for (const id of ['name', 'enter']) $(id).addEventListener('blur', () => scrollTo(0, 0));

function rename() {
  if (typed) {
    typed = false;
    call($('name').value.trim());
    store.setSettings({ name });
  }
  $('name').blur();
}

/* ---------- sharing ---------- */

$('invite').addEventListener('click', () => ($('sharing').hidden ? share() : show(null)));

/** Show the code of this board. It gets one the first time. */
async function share() {
  show('sharing');
  tellCode();
  people(true);
  if (prefs.code) return;
  const here = store;
  try {
    const code = await here.share();
    if (store === here) known(code), people();
  } catch {
    if (store === here) tellCode(navigator.onLine === false ? 'You’re offline. Connect to the internet to share this board.' : 'This board can’t be shared right now. Try again in a moment.');
  }
}
addEventListener('online', () => store && !$('sharing').hidden && share());

/** This is the code of the open board. */
function known(code) {
  prefs.code = code;
  remember();
  address(code, true);
  tellCode();
}

function tellCode(problem) {
  const { code } = prefs;
  $('code').textContent = code ?? '';
  $('code').hidden = !!problem;
  $('how').innerHTML = problem ?? `Friends type this code at <b>${location.host}</b> to ask to join. Nobody gets in until ${shelf.about(store.id)?.role === 'co-owner' ? 'the owner says' : 'you say'} yes.`;
  $('link').textContent = problem ? 'Try again' : byShareSheet() ? 'Send a link' : 'Copy link';
  $('link').disabled = !code && !problem;
}

const byShareSheet = () => matchMedia('(pointer: coarse)').matches && !!navigator.share;

$('link').addEventListener('click', async () => {
  if (!prefs.code) return share();
  const url = `${location.origin}${location.pathname}#${prefs.code}`;
  try {
    if (byShareSheet()) await navigator.share({ title: name || TITLE, url });
    else {
      await navigator.clipboard.writeText(url);
      toast('Link copied.');
    }
    show(null);
  } catch (e) {
    if (e.name !== 'AbortError') prompt('Copy this link to share the board:', url);
  }
});

/** Who is on this board, and who would like to be. */
async function people(anew) {
  const here = store, id = here.id;
  if (anew) $('people').replaceChildren();
  const r = await ask('board_people', { board: id }).catch(() => null);
  if (!r || store !== here || $('sharing').hidden) return;
  const row = (email, note, ...buttons) => {
    const li = document.createElement('li'), span = document.createElement('span'), small = document.createElement('small');
    span.textContent = email;
    small.textContent = note;
    span.append(small);
    li.append(span, ...buttons);
    return li;
  };
  const button = (text, look, act) => {
    const b = document.createElement('button');
    b.className = look;
    b.textContent = text;
    b.onclick = async () => {
      b.disabled = true;
      await act();
      if (store === here) people();
    };
    return b;
  };
  const answer = (w, yes) => library.answer({ board: id, person: w.person }, yes);
  $('people').replaceChildren(
    ...r.wanting.map((w) => row(w.email, 'Wants to join', button('Let in', 'main', () => answer(w, true)), button('Decline', 'soft', () => answer(w, false)))),
    ...(r.members.length > 1 ? r.members : []).map((m) => row(m.email, `${m.role === 'owner' ? 'Owner' : 'Co-owner'}${m.me ? ', you' : ''}`,
      ...(r.role === 'owner' && !m.me ? [button('Remove', 'soft', async () => {
        if (confirm(`Take ${m.email} off this board?`)) await ask('board_remove', { board: id, person: m.person }).catch(() => toast('That didn’t work. Try again.'));
      })] : []))),
  );
}

/** A dot on the Share button while someone is waiting to be let in. */
function badge() {
  $('invite').classList.toggle('asked', !!store && library.wanting.some((w) => w.board === store.id));
}

/* ---------- the home page ---------- */

const homeEvents = {
  open: (id) => openBoard(id),
  go: (folder) => goHome(folder),
  deliver: (id) => Live.deliver(id, shelf),
  toast: (...args) => toast(...args),
  /** The owner has let us in. */
  inn(b) {
    if (store?.id === b.id) return;
    toast(`You’re in. ${called(b)} is now in your library.`, 'Open', () => openBoard(b.id));
  },
  /** People who have just asked to join. */
  wants(news) {
    badge();
    if (!store) return;
    const here = news.find((w) => w.board === store.id), w = here ?? news[0];
    if (!$('sharing').hidden) people();
    else if (w) toast(`${w.email} wants to join ${here ? 'this' : called(w)}.`, here ? 'Review' : 'Let in', here ? () => (hideToast(), share()) : () => (hideToast(), library.answer(w, true)));
  },
};

$('leave').addEventListener('click', () => goHome());
$('trash').addEventListener('click', () => goHome('trash'));
$('backup').addEventListener('click', async () => {
  const button = $('backup'), label = button.querySelector('span');
  button.disabled = true;
  label.textContent = 'Starting…';
  try {
    const { makeBackup } = await import('./backup.js');
    const { data, count, missed } = await makeBackup(shelf, ask, board.surface, (n, total) => {
      label.textContent = `${n} / ${total}`;
    });
    if (!data) return toast(missed ? 'Couldn’t back up your boards. Please try again.' : 'Your library is empty.');
    const day = new Date().toLocaleDateString('sv');
    download(`Revision boards ${day}${missed ? ' (incomplete)' : ''}.zip`, data);
    if (missed) toast(`${missed} missing. See Backup errors.txt in the ZIP.`);
    else toast(`Backup ready with ${count} ${count === 1 ? 'PDF' : 'PDFs'}.`);
  } catch (e) {
    toast(e instanceof RangeError ? 'This library is too large for one ZIP.' : 'Couldn’t back up. Check your connection and try again.');
  } finally {
    label.textContent = 'Back up';
    button.disabled = false;
  }
});
$('new').addEventListener('click', () => {
  const start = (kind, paper) => openBoard(newBoardId(), { kind, paper, ...(library.at && { folder: library.at }) });
  menu($('new'), [
    ['Notebook', () => start('notebook', 'lined'), false, 'A4 pages, one below the other'],
    ['Whiteboard', () => start('board', 'squared'), false, 'Endless in every direction'],
    ['Folder', () => library.newFolder(), false, 'To keep things together'],
  ]);
});

/** To the home page: to this folder, or else to the one the open board is in. */
async function goHome(folder = shelf.about(store?.id)?.folder ?? library.at) {
  const kept = putAway();
  const other = library.at !== folder;
  library.at = folder && (folder === 'trash' || library.folder(folder) || !library.folders.length) ? folder : null;
  Object.assign(prefs, { board: '', code: null, view: null });
  remember();
  address(library.at ? `/${library.at}` : '');
  arrive('home');
  document.title = TITLE;
  if (other) $('home').scrollTop = 0;
  await kept;
  if (store) return;
  await library.draw(true);
  hear();
}

/** Ask what is new. */
let heard = 0;
async function hear() {
  heard = Date.now();
  await library.pull().catch(() => {}); // offline, say; there will be a next time
}
setInterval(() => {
  if (!me || document.hidden || Date.now() - heard < (store ? 15000 : 5000)) return;
  hear();
  if (store && !$('sharing').hidden) people();
}, 1000);

let asking = null; // the code we are waiting for an answer about
function waitFor(code) {
  asking = code;
  $('join').querySelector('button').disabled = !!code;
}

$('enter').addEventListener('input', () => {
  waitFor(null);
  problem('');
  if (written().length >= 6) join();
});
$('join').addEventListener('submit', (e) => {
  e.preventDefault();
  join();
});

/** The code someone typed. If they pasted a whole link, it is at the end. */
function written() {
  const end = $('enter').value.trim().split(/[#/]/).pop();
  return isBoardId(end) ? end : end.replace(/[\s-]/g, '').toUpperCase();
}

/** Ask to join the board with the code in the box. */
async function join(byLink = false) {
  const code = written();
  if (isBoardId(code)) return openBoard(code);
  if (asking === code) return;
  if (code.length < 6 && !byLink) {
    problem('A code has six letters.');
    return $('enter').focus(); // to carry on
  }
  problem('');
  waitFor(code);
  let r = { state: 'none' }, why = null;
  try {
    await shelf.ready;
    const id = shelf.find(code);
    if (id) r = { state: 'in', id };
    else if (isCode(code)) r = await library.join(code);
  } catch {
    why = navigator.onLine === false ? 'You’re offline. Connect to the internet, then try again.' : 'That didn’t work. Try again in a moment.';
  }
  if (asking !== code) return; // they have moved on
  waitFor(null);
  if (!why && r.state === 'in') return openBoard(r.id);
  if (!why && r.state === 'waiting') {
    $('enter').value = '';
    if (byLink) address('', true);
    return toast('Asked. You can open it as soon as the owner lets you in.');
  }
  problem(why ?? {
    none: 'No board has that code. Check the letters and try again.',
    declined: 'The owner said no. You can ask again tomorrow.',
    slow: 'Too many wrong codes. Try again in ten minutes.',
  }[r.state]);
  if (byLink) return;
  $('enter').focus();
  $('enter').select(); // so that they can just type over it
}

function problem(text) {
  $('problem').textContent = text;
}

/** How the board looks in the list: as you left it. */
let altered = false; // did we change anything since the last picture?
async function keepPreview() {
  if (!altered || (!board.strokes.length && !board.order.next)) return;
  altered = false;
  const { id } = store, src = board.snapshot();
  await shelf.setPreview(id, src);
  if (!shelf.about(id)?.online && !shelf.about(id)?.made) return;
  const pv = await ask('board_set_preview', { board: id, src }).catch(() => null);
  if (pv) shelf.setPreview(id, src, pv);
}

/** Boards that were written on offline and have not been opened since. */
function deliver() {
  if (me) for (const id of shelf.waiting()) if (id !== store?.id) Live.deliver(id, shelf);
}

/* ---------- export ---------- */

let making = false; // a file is being made

$('copy-image').addEventListener('click', async () => {
  const here = store, button = $('copy-image'), label = button.textContent;
  const offerDownload = (message) => {
    show(null);
    toast(message, 'Export image', () => {
      hideToast();
      if (store === here) $('image').click();
    });
  };
  if (!navigator.clipboard?.write || !window.ClipboardItem || ClipboardItem.supports?.('image/png') === false) {
    return offerDownload('This browser can’t copy images.');
  }
  making = true;
  refreshButtons();
  button.textContent = 'Copying image…';
  try {
    // Start the write during the tap. Safari can lose clipboard access if
    // we wait for the PNG to finish encoding first.
    const item = new ClipboardItem({ 'image/png': toImage(board) });
    await navigator.clipboard.write([item]);
    if (store !== here) return;
    show(null);
    toast('Image copied to clipboard.');
  } catch (e) {
    if (store === here) offerDownload(e.name === 'NotAllowedError' ? 'Clipboard access was blocked.' : 'Couldn’t copy the image.');
  } finally {
    if (store === here) button.textContent = label;
    making = false;
    refreshButtons();
  }
});

function offerExport() {
  const files = browserFiles;
  for (const [id, what, make] of [['image', 'image', toImage], ['pdf', 'PDF', toPdf]]) {
    const button = $(id);
    const hand = async (file, tapped) => {
      try {
        const how = await files.save(file, tapped);
        show(null);
        if (how !== 'shared') toast(`Your ${what} is ready.`);
      } catch (e) {
        const why = e?.code ?? '';
        if (why === 'declined') return;
        if (why === 'tap') {
          show(null);
          toast(`Your ${what} is ready.`, 'Save', () => {
            hideToast();
            hand(file, true);
          });
        } else toast(`Your ${what} could not be saved. Try again.`);
      }
    };
    button.hidden = false;
    button.addEventListener('click', async () => {
      const label = button.textContent;
      button.textContent = `Making your ${what}`;
      making = true;
      refreshButtons();
      let file = null;
      try {
        const day = new Date().toLocaleDateString('sv'); // 2026-12-22
        const title = name.replace(/[\\/:*?"<>|\s]+/g, ' ').trim() || (board.kind === 'notebook' ? 'Notebook' : 'Whiteboard');
        file = { filename: `${title} ${day}.${id === 'pdf' ? 'pdf' : 'png'}`, data: await make(board) };
      } catch {
        toast(`Your ${what} could not be made. Try again.`);
      }
      button.textContent = label;
      making = false;
      refreshButtons();
      if (file) hand(file);
    });
  }
}

/* ---------- messages ---------- */

let toastTimer = 0;
function toast(text, label, act) {
  const [span, button] = $('toast').children;
  span.textContent = text;
  button.hidden = !label;
  button.textContent = label ?? '';
  button.onclick = act ?? null;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, label ? 8000 : 5000);
  look();
}
function hideToast() {
  $('toast').hidden = true;
  look();
}

/** What an empty board says. */
function refreshHint() {
  const empty = !board.strokes.length && !board.order.slots.length && !board.others.size && !stroke && !editor.at;
  $('hint').hidden = !empty;
  if (!empty) return;
  const touch = navigator.maxTouchPoints > 1;
  const tips = kind() === 'text'
    ? [[touch ? 'Tap' : 'Click', 'to type'], ['Drag', 'to move words'], touch ? ['Two-finger tap', 'undoes'] : ['Scroll', 'to move']]
    : kind() === 'select'
    ? [[touch ? 'Circle or tap' : 'Circle or click', 'to select'], ['Drag', 'to move it'], ['Drag the corner', 'to resize it']]
    : kind() === 'shape'
    ? [['Drag', 'to draw a shape'], touch ? ['Two-finger tap', 'undoes'] : ['Shift', 'for squares and circles']]
    : !touch
    ? [['Drag', 'to write'], ['Scroll', 'to move'], ['Pinch', 'to zoom'], ['Paste', 'to add an image']]
    : fingerDraws()
      ? [['Pencil or finger', 'writes'], ['Two fingers', 'move and zoom'], ['Two-finger tap', 'undoes']]
      : [['Pencil', 'writes'], ['One finger', 'moves the board'], ['Two fingers', 'zoom'], ['Two-finger tap', 'undoes']];
  $('hint').querySelector('h1').textContent = opening ? 'Opening' : board.kind === 'notebook' ? 'Start writing' : 'Start anywhere';
  $('hint').querySelector('dl').innerHTML = opening ? '' : tips.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('');
}

/* ---------- keeping up with the view ---------- */

let lookTimer = 0;
/** After things settle: remember the view, and offer a way back if the ink is out of sight. */
function look() {
  clearTimeout(lookTimer);
  lookTimer = setTimeout(seen, 300);
}
function seen() {
  clearTimeout(lookTimer);
  if (!store) return;
  if (opening && board.kind === 'notebook' && prefs.view) return;
  prefs.view = board.view;
  remember();
  if ((board.strokes.length || board.order.slots.length) && shelf.about(store.id)) shelf.write(store.id, { view: board.view });
  $('find').hidden = !board.strokes.length || board.inkInSight || !$('toast').hidden;
}
board.onview = () => {
  const page = board.page >= board.sheetCount ? 'New page' : `Page ${board.page + 1} of ${board.sheetCount}`;
  const zoom = `${Math.round(board.zoom * 100)}%`;
  if ($('page-number').textContent !== page) $('page-number').textContent = page;
  if ($('zoom').textContent !== zoom) $('zoom').textContent = zoom;
  editor.place();
  if (hold?.going) carry();
  lasso.place();
  look();
};

// iPadOS can empty a canvas while the app is in the background, or close the app.
const wake = () => {
  if (!me) return;
  if (document.hidden) {
    stopTyping();
    if (store) keepPreview();
    return;
  }
  if (store) board.refresh();
  hear();
};
document.addEventListener('visibilitychange', wake);
addEventListener('pagehide', stopTyping);
addEventListener('pageshow', wake);
canvas.addEventListener('contextrestored', wake);

/* ---------- go ---------- */

function measured() {
  board.head = ($('rail').offsetHeight || 50) + 72; // and the pens
  board.resize();
}
new ResizeObserver(() => {
  measured();
  editor.place();
  lasso.place();
}).observe(canvas);
measured(); // before a board opens, so that it opens where it was left

/** Someone is signed in: their boards, please. */
function welcome(person) {
  me = person;
  if (prefs.person !== me.id) Object.assign(prefs, { person: me.id, board: null, code: null, view: null });
  shelf = new Shelf(me.id);
  library = new Library(me, shelf, homeEvents);
  $('person').textContent = me.email[0]?.toUpperCase() ?? '?';
  const to = sessionStorage.getItem('to');
  sessionStorage.removeItem('to');
  if (to && !location.hash) history.replaceState(null, '', location.pathname + to);
  // A Home Screen app always starts from the address it was made with. After the
  // first time, that means: carry on where you were.
  if (navigator.standalone || matchMedia('(display-mode: standalone)').matches) {
    const from = location.hash.slice(1);
    prefs.start ??= from;
    if (prefs.board && from === prefs.start) address(prefs.code ?? prefs.board, true);
  }
  remember();
  // Check cached Trash entries before opening a bookmarked board.
  shelf.ready.then(() => {
    if (!me) return;
    visit();
    deliver();
  });
  addEventListener('online', deliver);
}

(async () => {
  if (!ready) return signIn();
  const back = new URLSearchParams(location.search);
  if (back.has('error')) {
    history.replaceState(null, '', location.pathname);
    signIn('Google didn’t sign you in. Try again.');
  } else {
    // Whoever was here last can carry on at once, also offline.
    const person = (!back.has('code') && remembered()) || (await whoIsIt().catch(() => null));
    if (person) welcome(person);
    else signIn(back.has('code') ? 'That sign-in didn’t finish. Try again.' : '');
  }
  onPerson((person) => {
    if (person?.id === me?.id) return;
    if (!person || me) location.reload(); // signed out, or someone else, in another tab
    else welcome(person);
  });
})();
dress();
refreshButtons();
refreshHint();
offerExport();

function waitToOpen() {
  opening = true;
  clearTimeout(openTimer);
  openTimer = setTimeout(() => {
    opening = false; // the database is slow today; do not hold up the page
    refreshHint();
  }, 10000);
}
