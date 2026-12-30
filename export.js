// Turning the board into a file: one picture of everything, or A4 pages.

import { PAGE, PITCH, SURFACES } from './board.js';
import { loadImage } from './images.js';
import { extent, shape, spine } from './ink.js';
import { drawText } from './text.js';

/** The whole whiteboard or the current notebook page as a PNG. */
export async function toImage(board) {
  // Keep the page chosen at the tap, even if the notebook scrolls while
  // pictures are loading. Other pages don't need to be decoded.
  const { page, strokes } = board, top = page * PAGE.step;
  const needed = strokes.filter((s) => s.kind === 'image' &&
    (board.kind !== 'notebook' || (s.box[1] < top + PAGE.h && s.box[3] > top)));
  await Promise.all(needed.map((s) => loadImage(s.asset)));
  if (board.strokes !== strokes) throw new Error('The board changed while making the picture');
  const canvas = board.picture(page);
  try {
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
    if (!blob) throw new Error('The browser could not make the picture');
    return blob;
  } finally {
    canvas.width = canvas.height = 0; // Safari is slow to hand the memory back
  }
}

/* ---------- 1. Fitting an endless board onto pages ---------- */

// Writing keeps the size it had on the iPad's screen, unless it has to shrink to
// fit across the page. Pages turn at the clearest gap near the foot, so a line
// of working is not cut in half.

const SHORT = 595.28, LONG = 841.89; // A4, in points
const MARGIN = 28;
const TRUE = 72 / 132; // points per pixel on an iPad's screen
const WIDE = 1400; // pixels that still read well across an upright page
const VAST = 2000; // and across a sideways one; past this, look for columns
const GAP = 60; // clear pixels that set one part of the board apart from another
const ROW = 4; // pixels, the step when looking for a place to turn the page

function around(items) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { e } of items) {
    b[0] = Math.min(b[0], e[0]);
    b[1] = Math.min(b[1], e[1]);
    b[2] = Math.max(b[2], e[2]);
    b[3] = Math.max(b[3], e[3]);
  }
  return b;
}
const across = (items) => {
  const b = around(items);
  return b[2] - b[0];
};

/** Groups with clear space between them, left to right (axis 0) or top to
 *  bottom (axis 1). */
function apart(items, axis, gap) {
  const groups = [];
  let end = -Infinity;
  for (const it of [...items].sort((a, b) => a.e[axis] - b.e[axis])) {
    if (it.e[axis] > end + gap) groups.push([]);
    groups.at(-1).push(it);
    end = Math.max(end, it.e[axis + 2]);
  }
  return groups;
}

/** Work that has spread sideways, in parts that fit across a page. A part with
 *  no clear way through it is left whole, and shrinks. */
function blocks(items, px) {
  const w = across(items);
  if (w <= VAST * px) return [items];

  const columns = [];
  for (const g of apart(items, 0, GAP * px)) {
    const joined = columns.length ? columns.at(-1).concat(g) : null;
    if (joined && across(joined) <= WIDE * px) columns[columns.length - 1] = joined;
    else columns.push(g);
  }
  if (columns.length > 1) return columns.flatMap((g) => blocks(g, px));

  // One above the other instead, if that leaves both of them narrower.
  const rows = apart(items, 1, GAP * px);
  let best = null, least = w * 0.8;
  for (let i = 1; i < rows.length; i++) {
    const upper = rows.slice(0, i).flat(), lower = rows.slice(i).flat();
    const widest = Math.max(across(upper), across(lower));
    if (widest < least) (least = widest), (best = [upper, lower]);
  }
  return best ? best.flatMap((g) => blocks(g, px)) : [items];
}

/** Where each page starts and stops, down a block from y0 to y1. */
function turns(items, y0, y1, tall, px) {
  if (y1 - y0 <= tall + 0.01) return [[y0, y1]];
  const n = Math.ceil((y1 - y0) / ROW);
  const room = Math.max(1, Math.floor(tall / ROW));
  const ink = new Int32Array(n + 1); // strokes in each row
  const whole = new Int32Array(n + 1); // those worth keeping in one piece
  const clear = new Int32Array(n + 1); // size of the gap each row is in
  for (const { e } of items) {
    const a = Math.floor((e[1] - y0) / ROW), b = Math.min(n, Math.ceil((e[3] - y0) / ROW));
    ink[a]++;
    ink[b]--;
    // A long line down the margin has to be cut somewhere, so let it.
    if (e[3] - e[1] > tall * 0.6) continue;
    whole[a]++;
    whole[b]--;
  }
  for (let i = 1; i <= n; i++) (ink[i] += ink[i - 1]), (whole[i] += whole[i - 1]);
  for (let i = 0; i < n; i++) clear[i] = whole[i] ? 0 : (clear[i - 1] ?? 0) + 1;
  for (let i = n - 2; i >= 0; i--) if (clear[i] && clear[i + 1]) clear[i] = clear[i + 1];

  const out = [];
  let from = 0;
  while (n - from > room) {
    let turn = from + room, least = Infinity;
    for (let i = from + room; i > from + room * 0.2; i--) {
      // A wide gap beats a narrow one, any gap beats cutting through ink, and
      // otherwise the lower the better.
      const cost = whole[i] ? 1000 + 100 * whole[i] : -Math.min(clear[i] * ROW, 48 * px);
      const waste = (40 * px * (from + room - i)) / room;
      if (cost + waste < least) (least = cost + waste), (turn = i);
    }
    out.push([y0 + from * ROW, y0 + turn * ROW]);
    from = turn;
    while (!ink[from]) from++; // skip the blank stretch
  }
  out.push([y0 + from * ROW, y1]);
  return out;
}

/** Words count line by line, so that a page can turn between two of them. */
function pieces(s, n) {
  if (s.kind !== 'text') return [{ s, n, e: extent(s) }];
  return s.lines.filter((line) => line.text.trim()).map((line) => {
    const [x0, y0, x1, y1] = line.box, gap = (y1 - y0) * 0.15;
    return { s, n, line, e: [x0, y0 + gap, x1, y1 - gap] };
  });
}

/** The pages: size, scale, which corner of the board each shows, and its ink. */
export function layOut(strokes, pitch) {
  const items = strokes.flatMap(pieces);
  // Strokes know how far in the board was zoomed, so "the size it had on screen"
  // still holds for someone who zooms in to write.
  const zoom = strokes.map((s) => s.q).sort((a, b) => a - b)[strokes.length >> 1] / 16;
  const px = Math.max(1, 1 / zoom);
  const snap = (v) => (pitch ? Math.floor(v / pitch) * pitch : v);

  return blocks(items, px).flatMap((block) => {
    const [x0, y0, x1, y1] = around(block);
    const left = snap(x0);
    const fit = (width) => Math.min(TRUE * zoom, (width - 2 * MARGIN) / (x1 - left));
    // One line less than would fit, because each page starts on a ruled line.
    const tall = (height, k) => (height - 2 * MARGIN) / k - pitch;
    const sideways = x1 - left > WIDE * px || (fit(LONG) > fit(SHORT) && y1 - y0 <= tall(SHORT, fit(LONG)));
    const [w, h] = sideways ? [LONG, SHORT] : [SHORT, LONG];
    let k = fit(w);
    // Shrink a little sooner than start a new page for one last line.
    const whole = (h - 2 * MARGIN) / (y1 - y0 + pitch);
    if (whole < k && whole > k * 0.9) k = whole;

    return turns(block, y0, y1, tall(h, k), px).map(([from, to]) => ({
      w,
      h,
      k,
      left,
      top: snap(from),
      items: block
        .filter(({ e }) => {
          // Something caught on the turn goes where most of it is, or on both
          // pages if it is too big for the margin to hold the rest.
          const all = e[3] - e[1], here = Math.min(e[3], to) - Math.max(e[1], from);
          return here >= all / 2 || (here > 0 && all > (2 * MARGIN) / k);
        })
        .sort((a, b) => a.n - b.n),
    }));
  });
}

/** A notebook has its pages already. */
function leaves(board) {
  const items = board.strokes.flatMap(pieces), k = SHORT / PAGE.w;
  return Array.from({ length: Math.max(1, board.pages - 1) }, (_, i) => {
    const top = i * PAGE.step;
    return { w: SHORT, h: LONG, k, m: 0, left: 0, top, items: items.filter(({ e }) => e[3] > top && e[1] < top + PAGE.h).map((it) => ({ ...it })) };
  });
}

/* ---------- 2. Drawing a page ---------- */

const FINE = 20; // steps per pixel, so the file needs only whole numbers
const SHARP = 6; // pixels per point in pictures of typing, or 432 to the inch

const num = (v) => String(+v.toFixed(7));
const rgb = (hex) => [1, 3, 5].map((i) => num(+(parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3))).join(' ');

/** Takes the same calls as a canvas path and writes them in PDF's own terms. */
class Ops {
  out = '';

  constructor(x, y) {
    this.x = x;
    this.y = y;
  }
  #at(x, y) {
    return `${Math.round((x - this.x) * FINE)} ${Math.round((y - this.y) * FINE)} `;
  }
  moveTo(x, y) {
    this.out += `${this.#at(x, y)}m\n`;
  }
  lineTo(x, y) {
    this.out += `${this.#at(x, y)}l\n`;
  }
  bezierCurveTo(ax, ay, bx, by, x, y) {
    this.out += `${this.#at(ax, ay)}${this.#at(bx, by)}${this.#at(x, y)}c\n`;
  }
  closePath() {
    this.out += 'h\n';
  }
  arc(x, y, r, from, to) {
    const n = Math.ceil(Math.abs(to - from) / (Math.PI / 2) - 1e-9);
    const step = (to - from) / n, k = (4 / 3) * Math.tan(step / 4) * r;
    for (let i = 0; i < n; i++) {
      const a = from + i * step, b = a + step;
      const ex = x + r * Math.cos(b), ey = y + r * Math.sin(b);
      this.bezierCurveTo(
        x + r * Math.cos(a) - k * Math.sin(a), y + r * Math.sin(a) + k * Math.cos(a),
        ex + k * Math.sin(b), ey - k * Math.cos(b),
        ex, ey,
      );
    }
  }
}

/** The empty sheet, ruled right to the edges and in step with the ink. */
function ruled(paper, look, { w, h, k, m = MARGIN }) {
  let out = `${rgb(look.bg)} rg 0 0 ${w} ${h} re f\n`;
  if (!PITCH[paper]) return out;
  let gap = PITCH[paper] * k;
  while (gap < 5) gap *= 2;
  const first = m % gap;
  if (paper === 'dotted') {
    const dot = 1.5 * k;
    out += `${rgb(look.dot)} RG ${num(dot)} w [${num(dot)} ${num(gap - dot)}] 0 d\n`;
    for (let y = h - first; y > 0; y -= gap) out += `${num(first - dot / 2)} ${num(y)} m ${w} ${num(y)} l\n`;
    return `q ${out}S Q`;
  }
  out += `${rgb(look.line)} RG ${num(Math.max(0.25, k / 2))} w\n`;
  for (let y = h - first; y > 0; y -= gap) out += `0 ${num(y)} m ${w} ${num(y)} l\n`;
  if (paper === 'squared') for (let x = first; x < w; x += gap) out += `${num(x)} 0 m ${num(x)} ${h} l\n`;
  return `${out}S`;
}

/** A line of typing. A PDF can only write in fonts that are inside it, so this is
 *  a picture: one dot of ink, seen through a mask in the shape of the letters. */
async function lettering(file, { s, line }, k, look) {
  const [x0, y0, x1, y1] = s.box, m = line.box[0] - x0;
  const box = [x0, line.box[1] - m, line.box[2] + m, line.box[3] + m];
  const fine = Math.min(SHARP * k, 8000 / (x1 - x0)); // pixels per unit
  const canvas = document.createElement('canvas');
  const w = (canvas.width = Math.ceil((box[2] - box[0]) * fine));
  const h = (canvas.height = Math.ceil((box[3] - box[1]) * fine));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.setTransform(fine, 0, 0, fine, -box[0] * fine, -box[1] * fine);
  const print = (color) => {
    drawText(ctx, { w: s.w, lines: [line] }, color);
    return ctx.getImageData(0, 0, w, h).data;
  };
  const ink = look.ink[s.color], data = print('#000000');
  const emoji = data.some((v, i) => i % 4 !== 3 && v); // they bring their own colours
  const pixels = emoji ? print(ink) : data;
  canvas.width = canvas.height = 0;
  const n = await bitmap(file, w, h, pixels, emoji ? null : ink);
  return { n, x: box[0], y: box[1], w: w / fine, h: h / fine };
}

/** Keep the original pixels, even when the picture has been resized on the page. */
async function photo(file, s) {
  await loadImage(s.asset);
  const { image } = s.asset, canvas = document.createElement('canvas');
  const w = (canvas.width = image.naturalWidth), h = (canvas.height = image.naturalHeight);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const data = ctx.getImageData(0, 0, w, h).data;
  canvas.width = canvas.height = 0;
  const [x, y, right, bottom] = s.box;
  return { n: await bitmap(file, w, h, data), x, y, w: right - x, h: bottom - y };
}

/** Separate colours and opacity so that paper and earlier ink show through. */
async function bitmap(file, w, h, data, ink) {
  const mask = new Uint8Array(w * h);
  const dots = ink ? Uint8Array.from([1, 3, 5], (i) => parseInt(ink.slice(i, i + 2), 16)) : new Uint8Array(w * h * 3);
  for (let i = 0; i < mask.length; i++) {
    mask[i] = data[4 * i + 3];
    if (!ink) for (let j = 0; j < 3; j++) dots[3 * i + j] = data[4 * i + j];
  }
  const image = (w, h, space) => `/Type/XObject/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/Device${space}/BitsPerComponent 8`;
  const alpha = await file.stream(mask, image(w, h, 'Gray'));
  return file.stream(dots, `${ink ? image(1, 1, 'RGB') : image(w, h, 'RGB')}/SMask ${alpha} 0 R`);
}

function inked({ h, k, m = MARGIN, left, top, items }, look) {
  const pen = new Ops(left, top);
  pen.out = `q ${num(k / FINE)} 0 0 ${num(-k / FINE)} ${m} ${num(h - m)} cm 1 J 1 j\n`;
  let last = '';
  const use = (style) => {
    if (style !== last) pen.out += `${(last = style)}\n`;
  };
  for (const { s, picture: p } of items) {
    if (p) {
      use('/N gs');
      pen.out += `q ${[p.w, 0, 0, -p.h, p.x - left, p.y + p.h - top].map((v) => num(v * FINE)).join(' ')} cm /T${p.n} Do Q\n`;
      continue;
    }
    if (s.kind === 'pen') {
      // Its width changes along the way, so fill in its outline.
      use(`/N gs ${rgb(look.ink[s.color])} rg`);
      shape(s, undefined, undefined, pen);
      pen.out += 'f\n';
      continue;
    }
    const hl = s.kind === 'hl', dot = s.P.length === 3;
    const width = s.w * FINE * (dot ? 1.35 : 1);
    use(`/${hl ? 'H' : 'N'} gs ${rgb((hl ? look.hl : look.ink)[s.color])} RG ${num(width)} w`);
    spine(s.P, pen);
    if (dot) pen.lineTo(s.P[0] + 1 / FINE, s.P[1]); // not every reader draws a line of no length
    pen.out += 'S\n';
  }
  return `${pen.out}Q`;
}

/* ---------- 3. The file ---------- */

/** Just enough of the PDF format to hold numbered objects. The first four are
 *  kept back, because pages point to them before they can be written. */
class PdfFile {
  #parts = [];
  #size = 0;
  #at = [0, 0, 0, 0, 0];

  constructor() {
    this.#put('%PDF-1.4\n%');
    this.#put(new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // "this is not text"
  }
  #put(data) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    this.#parts.push(bytes);
    this.#size += bytes.length;
  }
  add(...body) {
    this.#at.push(0);
    return this.set(this.#at.length - 1, ...body);
  }
  set(n, ...body) {
    this.#at[n] = this.#size;
    for (const part of [`${n} 0 obj\n`, ...body, '\nendobj\n']) this.#put(part);
    return n;
  }
  async stream(body, how = '') {
    let data = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    if (globalThis.CompressionStream) {
      const zip = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
      data = new Uint8Array(await new Response(zip).arrayBuffer());
      how += '/Filter/FlateDecode';
    }
    return this.add(`<</Length ${data.length}${how}>>\nstream\n`, data, '\nendstream');
  }
  end() {
    const start = this.#size, rows = this.#at.slice(1).map((at) => `${String(at).padStart(10, '0')} 00000 n \n`);
    this.#put(`xref\n0 ${rows.length + 1}\n0000000000 65535 f \n${rows.join('')}`);
    this.#put(`trailer\n<</Size ${rows.length + 1}/Root 1 0 R/Info 4 0 R>>\nstartxref\n${start}\n%%EOF\n`);
    return new Blob(this.#parts, { type: 'application/pdf' });
  }
}

/** Everything on the board as A4 pages. Lines stay lines, so they are sharp at
 *  any zoom and in print. */
export async function toPdf(board) {
  const look = SURFACES[board.surface];
  const file = new PdfFile();
  const sheets = new Map(); // written once, and shared by every page like it
  const pages = [];
  const pictures = [], photos = new Map();
  for (const page of board.kind === 'notebook' || !board.strokes.length ? leaves(board) : layOut(board.strokes, PITCH[board.paper] ?? 0)) {
    const kind = `${page.w} ${page.k}`;
    if (!sheets.has(kind)) sheets.set(kind, await file.stream(ruled(board.paper, look, page)));
    for (const it of page.items) {
      if (it.line) pictures.push((it.picture = await lettering(file, it, page.k, look)));
      if (it.s.kind === 'image') {
        if (!photos.has(it.s)) {
          const p = await photo(file, it.s);
          photos.set(it.s, p);
          pictures.push(p);
        }
        it.picture = photos.get(it.s);
      }
    }
    const ink = await file.stream(inked(page, look));
    pages.push(file.add(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${page.w} ${page.h}]/Resources 3 0 R` +
      `/Group<</S/Transparency/CS/DeviceRGB>>/Contents[${sheets.get(kind)} 0 R ${ink} 0 R]>>`,
    ));
  }
  const mix = look.mix === 'multiply' ? 'Multiply' : 'Normal';
  const now = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  file.set(1, '<</Type/Catalog/Pages 2 0 R>>');
  file.set(2, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((n) => `${n} 0 R`).join(' ')}]>>`);
  file.set(3, `<</ExtGState<</N<</BM/Normal/CA 1>>/H<</BM/${mix}/CA ${look.strength}>>>>` +
    `/XObject<<${pictures.map(({ n }) => `/T${n} ${n} 0 R`).join('')}>>>>`);
  file.set(4, `<</Title(Revision boards)/CreationDate(D:${now}Z)>>`);
  return file.end();
}

/* ---------- handing the file over ---------- */

// Claude saves files itself. On a website of its own the browser does it: the
// share sheet on an iPad or phone (Files, GoodNotes, AirDrop, Print), an
// ordinary download on a computer. Fails with the same codes as Claude's own,
// plus 'tap': the browser wants a fresh tap before it opens the share sheet.
export const browserFiles = {
  async save({ filename, data }, tapped = false) {
    const file = new File([data], filename, { type: data.type });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return 'shared';
      } catch (e) {
        if (e.name === 'AbortError') throw { code: 'declined' }; // they closed the sheet
        if (e.name === 'NotAllowedError' && !tapped) throw { code: 'tap' };
      }
    }
    download(filename, file);
    return 'downloaded';
  },
};

export function download(filename, file) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
