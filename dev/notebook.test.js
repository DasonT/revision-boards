import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeStroke, pack, unpack } from '../ink.js';
import { PageOrder, sheetOf } from '../notebook.js';

globalThis.matchMedia = () => ({ matches: false });
const { Board, PAGE, pageCount } = await import('../board.js');
const { toImage } = await import('../export.js');
const line = (page) => makeStroke({
  id: String(page), kind: 'ball', q: 16, w: 2, z: page, color: 0,
  P: [100, page * PAGE.step + 480, .5, 450, page * PAGE.step + 490, .5],
});

test('the last page stays blank and only writing on it grows the notebook', () => {
  assert.equal(pageCount([]), 1);
  assert.equal(pageCount([line(20), line(3)]), 22);
  assert.equal(pageCount([{ box: [0, PAGE.h - 4, 10, PAGE.h + 20] }]), 2);
});

test('swapping keeps intermediate pages in place, moving shifts them by one', () => {
  const original = new PageOrder();
  const swap = original.edit(4, 'swap', 0, 3);
  assert.deepEqual(swap.slots, [3, 1, 2, 0]);
  assert.deepEqual(original.edit(4, 'move', 0, 3).slots, [1, 2, 3, 0]);
  assert.deepEqual(original.edit(4, 'move', 3, 0).slots, [3, 0, 1, 2]);
  const s = line(0);
  assert.equal(sheetOf(swap.display(s)), 3);
  assert.deepEqual(pack(original.display(swap.display(s), swap)), pack(s));
  assert.deepEqual(original.slots, []);
});

test('ink and pictures stay on their sheet across inserts, deletion, new writing and reload', () => {
  const inserted = new PageOrder().edit(3, 'insert', 1);
  const picture = { kind: 'image', id: 'photo', asset: {}, box: [10, 80, 200, 240] };
  const last = inserted.display(line(2));
  assert.equal(sheetOf(last), 3);
  const raw = pack(inserted.store(line(1)));
  assert.equal(sheetOf(unpack('new', raw)), 3);
  const deleted = inserted.edit(4, 'delete', 2);
  const saved = PageOrder.read(deleted.edit(3, 'swap', 0, 1).pack());
  assert.deepEqual(saved.slots, [3, 0, 2]);
  assert.equal(saved.display(line(1)), null);
  assert.equal(sheetOf(saved.display(unpack('new', raw))), 0);
  assert.equal(sheetOf(saved.display(last, inserted)), 2);
  assert.equal(sheetOf(saved.display(picture)), 1);
  assert.equal(saved.display(picture).asset, picture.asset);
  // Scroll down and use the automatic spare. The deleted slot stays unused.
  assert.equal(sheetOf(saved.store(line(3))), 4);
  assert.equal(sheetOf(saved.display(line(4))), 3);
  assert.deepEqual(saved.edit(4, 'insert', 4).slots, [3, 0, 2, 4, 5]);
});

test('reject invalid shared page orders before allocating sheets', () => {
  assert.deepEqual(PageOrder.read(null), new PageOrder());
  for (const text of ['bad', '[]', '[2,0,0]', '[1,1]', '[1,-1]', '[3,0.2]', '[99999999]']) {
    assert.equal(PageOrder.read([4, 0, 0, 0, 0, text]), null);
  }
});

test('a PNG keeps the page chosen at the tap and ignores pictures on other pages', async () => {
  const png = new Blob(['page two'], { type: 'image/png' });
  const canvas = { width: 2520, height: 3564, toBlob: (done, type) => done(type === png.type ? png : null) };
  const board = {
    kind: 'notebook', page: 1,
    strokes: [
      { kind: 'image', box: [0, 100, 80, 200], get asset() { throw new Error('Unrelated page'); } },
      { kind: 'image', box: [0, PAGE.step, 80, PAGE.step + 100], asset: { ready: Promise.resolve() } },
    ],
    picture(page) {
      assert.equal(page, 1);
      return canvas;
    },
  };
  const image = toImage(board);
  board.page = 2;
  assert.equal(await image, png);
  assert.equal(canvas.width, 0);

  const previous = toImage(board);
  board.strokes = []; // left the board while the image was being made
  await assert.rejects(previous, /board changed/);
});

function notebook() {
  // Only record drawing work. Drive the animation frames ourselves.
  let draw, desk;
  const noop = () => {};
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.requestAnimationFrame = (fn) => { draw = fn; return 1; };
  globalThis.cancelAnimationFrame = noop;
  const canvas = () => {
    const el = { style: {}, clientWidth: 900, clientHeight: 700, strokes: 0 };
    const ctx = { save: noop, restore: noop, clip: noop, beginPath: noop, rect: noop, fillRect: noop, drawImage: noop,
      setTransform: noop, moveTo: noop, bezierCurveTo: noop, stroke: () => el.strokes++ };
    el.getContext = () => ctx;
    el.after = (node) => { desk = node; };
    el.remove = () => {
      desk.children.splice(desk.children.indexOf(el), 1);
      el.parentNode = null;
    };
    return el;
  };
  globalThis.document = {
    createElement: (tag) => tag === 'canvas' ? canvas() : {
      style: {}, children: [], setAttribute: noop,
      append(el) { this.children.push(el); el.parentNode = this; },
      replaceChildren() { for (const el of [...this.children]) el.remove(); },
    },
  };
  const b = new Board(canvas());
  b.resize();
  b.setKind('notebook');
  return { b, desk, draw: () => draw() };
}

test('zoom reveals adjacent pages, reuses their ink, and drops stale previews after an edit', () => {
  const { b, desk, draw } = notebook();
  const first = line(0), second = line(1);
  b.change([first, second], []);
  // Start on the spare sheet. A zoom out must show ink beyond that viewport.
  b.view = { x: 420, y: 2 * PAGE.step + 550, zoom: 1 };
  draw();
  for (const zoom of [.25, .23, .2]) {
    b.view = { x: 420, y: 1800, zoom };
    draw();
    assert.equal(desk.hidden, false);
    assert.deepEqual(desk.children.map((c) => c.strokes), [1, 1, 0]);
  }
  const before = [...desk.children];
  b.change([], [first]);
  draw();
  assert.equal(before[0].width, 0);
  assert.ok(desk.children.includes(before[1]));
  assert.equal(desk.children.reduce((sum, c) => sum + c.strokes, 0), 1);
  b.view = { x: 420, y: 2 * PAGE.step + 550, zoom: 1 };
  draw();
  assert.equal(desk.hidden, true);
  assert.equal(desk.children.length, 0);
  b.reset();
  assert.equal(before[1].width, 0);
  assert.equal(b.pages, 1);
});

test('inserting and deleting retain empty sheets and undo restores the ink', () => {
  const { b } = notebook(), second = line(1);
  b.change([second], []);
  const original = b.order, after = original.edit(b.sheetCount, 'insert', 0);
  b.arrange(after);
  assert.equal(b.sheetCount, 3);
  assert.equal(sheetOf(b.byId.get(second.id)), 2);
  b.arrange(after.edit(3, 'delete', 2));
  assert.equal(b.sheetCount, 2); // two retained blanks
  assert.equal(b.byId.size, 0);
  b.arrange(original, [second]);
  assert.equal(b.sheetCount, 2);
  assert.equal(b.byId.get(second.id), second);
  b.reset();
  assert.equal(b.order.next, 0);
  assert.equal(b.pages, 1);
});
