// Ink geometry: raw pen samples in, smooth outlines out.
// Nothing here touches the screen, so it can be run and tested on its own.
//
// Points are kept in flat arrays: [x, y, pressure, x, y, pressure, ...]

import { validImage } from './images.js';
import { LONGEST, makeText } from './text.js';

const TAU = Math.PI * 2;

/* ---------- 1. Steadying the hand ---------- */

// Each reading is moved onto a smooth curve fitted through the readings on both
// sides of it, so ink comes out calm without trailing behind the pen. The curve
// is fitted to a longer and longer stretch for as long as it still passes within
// CLOSE of what was written: long lines come out steady, and corners stay sharp.
const SPANS = [40, 60, 90, 135]; // ms on each side
const CLOSE = 0.18; // px
const ROUNDED = 0.14; // px more, when positions only arrive as whole pixels

/** The curve (a parabola in time) that best fits the readings within h ms of
 *  reading i: where it puts that reading, its speed there, and how far the
 *  readings sit from it on average. */
function fit(R, i, h) {
  const { x, y, t } = R[i];
  let a = i, b = i;
  while (a > 0 && t - R[a - 1].t < h) a--;
  while (b < R.length - 1 && R[b + 1].t - t < h) b++;
  if (b - a < 2) return null;
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0;
  let x0 = 0, x1 = 0, x2 = 0, y0 = 0, y1 = 0, y2 = 0, press = 0;
  for (let j = a; j <= b; j++) {
    const u = (R[j].t - t) / h;
    const w = (1 - u * u) ** 2, wu = w * u, wuu = wu * u;
    const dx = R[j].x - x, dy = R[j].y - y;
    s0 += w, s1 += wu, s2 += wuu, s3 += wuu * u, s4 += wuu * u * u;
    x0 += w * dx, x1 += wu * dx, x2 += wuu * dx;
    y0 += w * dy, y1 += wu * dy, y2 += wuu * dy;
    press += w * R[j].p;
  }
  const A = s2 * s4 - s3 * s3, B = s1 * s4 - s2 * s3, D = s1 * s3 - s2 * s2;
  const E = s0 * s4 - s2 * s2, F = s0 * s3 - s1 * s2, H = s0 * s2 - s1 * s1;
  const det = s0 * A - s1 * B + s2 * D;
  if (!(det > 1e-9 * s0 ** 3)) return null;
  const cx = (x0 * A - x1 * B + x2 * D) / det, cy = (y0 * A - y1 * B + y2 * D) / det;
  const vx = (-x0 * B + x1 * E - x2 * F) / det, vy = (-y0 * B + y1 * E - y2 * F) / det;
  const ax = (x0 * D - x1 * F + x2 * H) / det, ay = (y0 * D - y1 * F + y2 * H) / det;
  const v = Math.hypot(vx, vy);
  let miss = 0;
  for (let j = a; j <= b; j++) {
    const u = (R[j].t - t) / h, w = (1 - u * u) ** 2;
    const ex = R[j].x - x - cx - vx * u - ax * u * u;
    const ey = R[j].y - y - cy - vy * u - ay * u * u;
    // Sideways only: being early or late along the line does not show.
    const off = v > 0.3 ? (ex * vy - ey * vx) / v : Math.hypot(ex, ey);
    miss += w * off * off;
  }
  return { x: x + cx, y: y + cy, vx, vy, p: press / s0, miss: Math.sqrt(miss / s0) };
}

/* ---------- 2. Choosing which points to keep ---------- */

const BEND = 0.25; // px a point may sit off the line before it has to be kept
const REACH = 5; // px, the longest gap between two kept points
const STIR = 0.3; // px of movement that counts as movement

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function keep(kept, loose, s) {
  if (!kept.length) return void kept.push(s);
  if (dist(loose.at(-1) ?? kept.at(-1), s) < STIR) return;
  // Keep whichever skipped point strays furthest from the straight line to
  // here, until none strays far enough to matter.
  for (;;) {
    const from = kept.at(-1);
    let far = -1, worst = BEND;
    for (let i = 0; i < loose.length; i++) {
      const d = toSegment(loose[i].x, loose[i].y, from.x, from.y, s.x, s.y);
      if (d > worst) (worst = d), (far = i);
    }
    if (far < 0) break;
    kept.push(loose[far]);
    loose.splice(0, far + 1);
  }
  if (dist(kept.at(-1), s) >= REACH) {
    kept.push(s);
    loose.length = 0;
  } else loose.push(s);
}

/** Collects one stroke, in screen pixels. */
export class Trace {
  kept = []; // points that will not move again
  #loose = [];
  #raw = []; // readings as they came
  #next = 0; // the first reading that later ones can still move
  #start = 0;
  #peak = 0;
  #whole = true;

  add(x, y, p, t) {
    const R = this.#raw, last = R.at(-1);
    if (!last) this.#start = t;
    else if (!(t > last.t)) t = last.t + 4; // some browsers stamp a whole batch alike
    this.#whole &&= Number.isInteger(x) && Number.isInteger(y);
    this.#peak = Math.max(this.#peak, p);
    R.push({ x, y, p, t });
    for (;;) {
      const s = this.#steady(this.#next);
      if (!s.sure) break; // always true of the newest reading
      keep(this.kept, this.#loose, s);
      this.#next++;
    }
    let old = 0;
    while (old < this.#next && R[this.#next].t - R[old].t > 2 * SPANS.at(-1)) old++;
    if (old > 100) {
      R.splice(0, old);
      this.#next -= old;
    }
  }

  /** Reading i in its smoothed place, and whether that is final. */
  #steady(i) {
    const R = this.#raw, q = R[i];
    const before = q.t - this.#start, after = R.at(-1).t - q.t;
    const close = CLOSE + (this.#whole ? ROUNDED : 0);
    const s = { x: q.x, y: q.y, p: q.p, t: q.t, sure: after >= SPANS[0] };
    let f = fit(R, i, SPANS[0]);
    if (!f) return s;
    let vx = f.vx / SPANS[0], vy = f.vy / SPANS[0];
    s.x = f.x;
    s.y = f.y;
    s.p = f.p;
    if (!s.sure || f.miss > close) return s;
    for (const h of SPANS.slice(1)) {
      if (h > before) break;
      if (h > after) {
        s.sure = false;
        break;
      }
      f = fit(R, i, h);
      const share = f ? Math.min(1, 2 - f.miss / close) : 0;
      if (share <= 0) break;
      // Ease into the longer stretch, and only sideways, so neighbours agree.
      const v = Math.hypot(vx, vy) || 1, nx = -vy / v, ny = vx / v;
      const d = ((f.x - s.x) * nx + (f.y - s.y) * ny) * share;
      s.x += nx * d;
      s.y += ny * d;
      s.p = f.p;
      vx += (f.vx / h - vx) * share;
      vy += (f.vy / h - vy) * share;
      if (share < 1) break;
    }
    return s;
  }

  /** Where the pen should be `ms` after its last reading, going by its speed. */
  guess(ms) {
    const R = this.#raw, q = R.at(-1);
    let n = 0, s0 = 0, s1 = 0, s2 = 0, x0 = 0, x1 = 0, y0 = 0, y1 = 0;
    for (let j = R.length - 1; j >= 0 && q.t - R[j].t < 25; j--, n++) {
      const u = (R[j].t - q.t) / 25, w = (1 - u * u) ** 2;
      const dx = R[j].x - q.x, dy = R[j].y - q.y;
      s0 += w, s1 += w * u, s2 += w * u * u;
      x0 += w * dx, x1 += w * u * dx, y0 += w * dy, y1 += w * u * dy;
    }
    const d = s0 * s2 - s1 * s1;
    if (n < 2 || d < 1e-9) return [];
    const k = ms / 25 / d;
    return [{ x: q.x + (x1 * s0 - x0 * s1) * k, y: q.y + (y1 * s0 - y0 * s1) * k }];
  }

  /** The stroke as it should look right now: up to the pen, then on to where it
   *  is expected to be by the time this is on screen. */
  soFar(ahead = []) {
    const pts = this.kept.slice(), loose = this.#loose.slice();
    let s;
    for (let i = this.#next; i < this.#raw.length; i++) keep(pts, loose, (s = this.#steady(i)));
    for (const q of [s, ...ahead]) {
      if (dist(pts.at(-1), q) > 0.15) pts.push({ ...s, x: q.x, y: q.y });
    }
    return pts;
  }

  /** The finished stroke. A press that hardly moved becomes a single dot. */
  finish() {
    const pts = this.soFar();
    const a = pts[0];
    if (pts.every((q) => dist(a, q) < 1)) return [{ x: a.x, y: a.y, p: this.#peak }];
    return pts;
  }
}

/* ---------- 3. A smooth curve through the kept points ---------- */

const c = [0, 0, 0, 0];

/** Bezier handles for the piece between point i and i + 1 (centripetal
 *  Catmull-Rom, which never loops or overshoots on uneven spacing). */
function handles(P, i) {
  const a = i * 3;
  const x1 = P[a], y1 = P[a + 1], x2 = P[a + 3], y2 = P[a + 4];
  const dx = x2 - x1, dy = y2 - y1;
  const d = Math.sqrt(Math.hypot(dx, dy));
  let mx = dx, my = dy, nx = dx, ny = dy;
  if (d > 1e-4) {
    if (i > 0) {
      const ux = x1 - P[a - 3], uy = y1 - P[a - 2];
      const e = Math.sqrt(Math.hypot(ux, uy));
      if (e > 1e-4) {
        mx = d * (ux / e - (ux + dx) / (e + d)) + dx;
        my = d * (uy / e - (uy + dy) / (e + d)) + dy;
      }
    }
    if (a + 7 < P.length) {
      const vx = P[a + 6] - x2, vy = P[a + 7] - y2;
      const e = Math.sqrt(Math.hypot(vx, vy));
      if (e > 1e-4) {
        nx = d * (vx / e - (vx + dx) / (e + d)) + dx;
        ny = d * (vy / e - (vy + dy) / (e + d)) + dy;
      }
    }
  }
  c[0] = x1 + mx / 3;
  c[1] = y1 + my / 3;
  c[2] = x2 - nx / 3;
  c[3] = y2 - ny / 3;
  return c;
}

const cubic = (a, b, d, e, t) => {
  const s = 1 - t;
  return s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * d + t * t * t * e;
};

/** The line down the middle of a stroke, as curves. */
export function spine(P, path) {
  path.moveTo(P[0], P[1]);
  for (let i = 0; i < P.length / 3 - 1; i++) {
    const [ax, ay, bx, by] = handles(P, i);
    path.bezierCurveTo(ax, ay, bx, by, P[i * 3 + 3], P[i * 3 + 4]);
  }
}

/** Turns points from..to into closely spaced [x, y, radius] samples that stay
 *  within `tol` of the true curve. */
export function flatten(P, radius, tol, from = 0, to = P.length / 3 - 1) {
  const out = [P[from * 3], P[from * 3 + 1], radius(P[from * 3 + 2])];
  for (let i = from; i < to; i++) {
    const a = i * 3;
    const x1 = P[a], y1 = P[a + 1], p1 = P[a + 2];
    const x2 = P[a + 3], y2 = P[a + 4], p2 = P[a + 5];
    const [ax, ay, bx, by] = handles(P, i);
    const wobble = Math.max(
      Math.hypot(x1 - 2 * ax + bx, y1 - 2 * ay + by),
      Math.hypot(ax - 2 * bx + x2, ay - 2 * by + y2),
    );
    const n = Math.min(24, Math.max(1, Math.ceil(Math.sqrt((0.75 * wobble) / tol))));
    for (let j = 1; j <= n; j++) {
      const t = j / n;
      out.push(cubic(x1, ax, bx, x2, t), cubic(y1, ay, by, y2, t), radius(p1 + (p2 - p1) * t));
    }
  }
  return out;
}

/* ---------- 4. The inked outline ---------- */

/** Draws samples as one fillable shape. Where the line turns too tightly for
 *  its own thickness the shape is cut into round-ended pieces that all wind the
 *  same way, so filling it can never leave a hole or a nick. */
export function outline(S, path) {
  const X = [], Y = [], R = [], DX = [], DY = [], L = [];
  for (let i = 0; i < S.length; i += 3) {
    const n = X.length;
    if (n) {
      const dx = S[i] - X[n - 1], dy = S[i + 1] - Y[n - 1], l = Math.hypot(dx, dy);
      if (l < 1e-4) continue;
      DX.push(dx / l);
      DY.push(dy / l);
      L.push(l);
    }
    X.push(S[i]);
    Y.push(S[i + 1]);
    R.push(S[i + 2]);
  }
  const end = X.length - 1;
  if (!end) {
    path.moveTo(X[0] + R[0], Y[0]);
    path.arc(X[0], Y[0], R[0], 0, -TAU, true);
    path.closePath();
    return path;
  }

  const cut = new Uint8Array(end + 1);
  const cos = new Float64Array(end + 1).fill(1);
  const lean = new Float64Array(end + 1); // tan of half the turn at each joint
  for (let i = 1; i < end; i++) {
    const k = DX[i - 1] * DX[i] + DY[i - 1] * DY[i];
    cos[i] = k;
    lean[i] = k > -0.999 ? Math.sqrt(Math.max(0, (1 - k) / (1 + k))) : 1e3;
    if (k < 0.8) cut[i] = 1;
  }
  for (let i = 0; i < end; i++) {
    if (R[i] * lean[i] + R[i + 1] * lean[i + 1] > 0.9 * L[i]) cut[i] = cut[i + 1] = 1;
  }

  const side = (i, a, b, s) => {
    let nx, ny, r = R[i] * s;
    if (i === a) (nx = -DY[a]), (ny = DX[a]);
    else if (i === b) (nx = -DY[b - 1]), (ny = DX[b - 1]);
    else {
      nx = -DY[i - 1] - DY[i];
      ny = DX[i - 1] + DX[i];
      r /= 1 + cos[i]; // unit bisector and mitre length in one step
    }
    path.lineTo(X[i] + nx * r, Y[i] + ny * r);
  };

  for (let a = 0, b = 1; b <= end; b++) {
    if (b < end && !cut[b]) continue;
    path.moveTo(X[a] - DY[a] * R[a], Y[a] + DX[a] * R[a]);
    for (let i = a + 1; i <= b; i++) side(i, a, b, 1);
    let turn = Math.atan2(DY[b - 1], DX[b - 1]);
    path.arc(X[b], Y[b], R[b], turn + TAU / 4, turn - TAU / 4, true);
    for (let i = b - 1; i >= a; i--) side(i, a, b, -1);
    turn = Math.atan2(DY[a], DX[a]);
    path.arc(X[a], Y[a], R[a], turn - TAU / 4, turn - (TAU * 3) / 4, true);
    path.closePath();
    a = b;
  }
  return path;
}

/* ---------- 5. Strokes ---------- */

// A stroke: { id, kind: 'ball' | 'hl' | 'pen', color, w, z, q, P }
//   kind   ballpoint, highlighter, or the older pen whose width follows pressure
//   color  index into the board's palette, so ink can change with the board
//   w      width at 100% zoom
//   z      stacking order
//   q      steps per unit; finer for strokes drawn while zoomed in

/** Pressure that gives a pen exactly its nominal width (mouse and finger). */
export const EVEN = 0.178;
const girth = (p) => 0.62 + 0.9 * Math.sqrt(p);

/** Snaps points to the stroke's own grid, so what you see is what is saved. */
export function makeStroke(s) {
  const P = s.P.map((v, i) => (i % 3 === 2 ? Math.round(Math.min(1, Math.max(0, v)) * 63) / 63 : Math.round(v * s.q) / s.q));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, gap = 0;
  for (let i = 0; i < P.length; i += 3) {
    x0 = Math.min(x0, P[i]);
    x1 = Math.max(x1, P[i]);
    y0 = Math.min(y0, P[i + 1]);
    y1 = Math.max(y1, P[i + 1]);
    if (i) gap = Math.max(gap, Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2]));
  }
  const m = s.w + gap * 0.2; // room for thickness, and for curves between points
  return { ...s, P, box: [x0 - m, y0 - m, x1 + m, y1 + m], path: null };
}

/** The fillable shape of a stroke, or of the part between two of its points. */
export function shape(s, from = 0, to = s.P.length / 3 - 1, path = new Path2D()) {
  const half = s.w / 2;
  if (s.P.length === 3) return outline([s.P[0], s.P[1], half * (s.live ? 1 : 1.35)], path);
  const radius = s.kind === 'pen' ? (p) => half * girth(p) : () => half;
  return outline(flatten(s.P, radius, 0.64 / s.q, from, to), path);
}

/* ---------- 6. Rubbing out ---------- */

function toSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l = dx * dx + dy * dy;
  const t = l ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function between(ax, ay, bx, by, cx, cy, dx, dy) {
  const side = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  if (
    side(ax, ay, bx, by, cx, cy) * side(ax, ay, bx, by, dx, dy) < 0 &&
    side(cx, cy, dx, dy, ax, ay) * side(cx, cy, dx, dy, bx, by) < 0
  ) return 0;
  return Math.min(
    toSegment(ax, ay, cx, cy, dx, dy),
    toSegment(bx, by, cx, cy, dx, dy),
    toSegment(cx, cy, ax, ay, bx, by),
    toSegment(dx, dy, ax, ay, bx, by),
  );
}

const missesBox = (box, ax, ay, bx, by, r) =>
  Math.max(ax, bx) + r < box[0] || Math.min(ax, bx) - r > box[2] ||
  Math.max(ay, by) + r < box[1] || Math.min(ay, by) - r > box[3];

/** How far the line from a to b stays from a rectangle. */
function toBox([x0, y0, x1, y1], ax, ay, bx, by) {
  if (ax > x0 && ax < x1 && ay > y0 && ay < y1) return 0;
  return Math.min(
    between(ax, ay, bx, by, x0, y0, x1, y0),
    between(ax, ay, bx, by, x1, y0, x1, y1),
    between(ax, ay, bx, by, x1, y1, x0, y1),
    between(ax, ay, bx, by, x0, y1, x0, y0),
  );
}

/** Does an eraser of radius r moving from a to b touch this stroke? */
export function touched(s, [ax, ay], [bx, by], r) {
  if (missesBox(s.box, ax, ay, bx, by, r)) return false;
  if (s.kind === 'image') return toBox(s.box, ax, ay, bx, by) < r;
  if (s.kind === 'text') return s.lines.some(({ box }) => toBox(box, ax, ay, bx, by) < r);
  const P = s.P, reach = r + s.w / 2;
  if (P.length === 3) return toSegment(P[0], P[1], ax, ay, bx, by) < reach;
  for (let i = 0; i + 5 < P.length; i += 3) {
    if (between(P[i], P[i + 1], P[i + 3], P[i + 4], ax, ay, bx, by) < reach) return true;
  }
  return false;
}

/** Removes only the part of a stroke under the eraser. Returns null if nothing
 *  was touched, otherwise the point lists of whatever is left. Typed words go all
 *  at once. */
export function carve(s, [ax, ay], [bx, by], r, step) {
  if (missesBox(s.box, ax, ay, bx, by, r)) return null;
  if (s.kind === 'text') return touched(s, [ax, ay], [bx, by], r) ? [] : null;
  const P = s.P, last = P.length / 3 - 1;
  const under = (x, y) => toSegment(x, y, ax, ay, bx, by) < r;
  const pieces = [];
  let run = [], hit = false;
  const visit = (x, y, p) => {
    if (under(x, y)) {
      hit = true;
      if (run.length) pieces.push(run);
      run = [];
    } else run.push(x, y, p);
  };
  for (let i = 0; i <= last; i++) {
    const a = i * 3, x1 = P[a], y1 = P[a + 1], p1 = P[a + 2];
    visit(x1, y1, p1);
    if (i === last) break;
    const x2 = P[a + 3], y2 = P[a + 4], p2 = P[a + 5];
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (between(x1, y1, x2, y2, ax, ay, bx, by) > r + len * 0.2) continue;
    const [cx, cy, dx, dy] = handles(P, i);
    const n = Math.min(200, Math.ceil(len / step));
    const extra = [];
    for (let j = 1; j < n; j++) {
      const t = j / n;
      extra.push([cubic(x1, cx, dx, x2, t), cubic(y1, cy, dy, y2, t), p1 + (p2 - p1) * t]);
    }
    // Finer points are only worth keeping where the cut falls.
    if (under(x1, y1) || under(x2, y2) || extra.some(([x, y]) => under(x, y))) extra.forEach((e) => visit(...e));
  }
  if (!hit) return null;
  if (run.length) pieces.push(run);
  return pieces.filter((q) => {
    let len = 0;
    for (let i = 3; i < q.length; i += 3) len += Math.hypot(q[i] - q[i - 3], q[i + 1] - q[i - 2]);
    return len > step;
  });
}

/* ---------- 7. Selecting and moving ---------- */

/** How many times a loop goes around a point. Its ends count as joined. */
function turns(X, Y, x, y) {
  let n = 0;
  for (let i = 0, j = X.length - 1; i < X.length; j = i++) {
    if (Y[j] <= y !== Y[i] <= y && X[j] + ((y - Y[j]) / (Y[i] - Y[j])) * (X[i] - X[j]) > x) n += Y[i] > Y[j] ? 1 : -1;
  }
  return n;
}

/** Visits some twenty places along a stroke, all as far apart, or on typed words. */
function along(s, visit) {
  if (s.kind === 'image') {
    const [x, y, right, bottom] = s.box;
    for (let i = 1; i < 10; i += 2) for (let j = 1; j < 10; j += 2) {
      visit(x + (right - x) * i / 10, y + (bottom - y) * j / 10);
    }
    return;
  }
  if (s.kind === 'text') {
    for (const { box } of s.lines) for (let x = box[0] + s.w / 4; x < box[2]; x += s.w / 2) visit(x, (box[1] + box[3]) / 2);
    return;
  }
  const P = s.P;
  let length = 0;
  for (let i = 3; i < P.length; i += 3) length += Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2]);
  const step = length / 20 || 1;
  visit(P[0], P[1]);
  for (let i = 3, next = step; i < P.length; i += 3) {
    const x = P[i - 3], y = P[i - 2], dx = P[i] - x, dy = P[i + 1] - y, l = Math.hypot(dx, dy);
    for (; next <= l; next += step) visit(x + (dx * next) / l, y + (dy * next) / l);
    next -= l;
  }
}

/** The strokes and words that are mostly inside a loop drawn around them. */
export function caught(strokes, loop) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of loop) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  // Around a large loop, points this close together make no difference.
  const near = Math.hypot(x1 - x0, y1 - y0) / 200, X = [], Y = [];
  for (const [x, y] of loop) {
    if (X.length && Math.hypot(x - X.at(-1), y - Y.at(-1)) < near) continue;
    X.push(x);
    Y.push(y);
  }
  return strokes.filter((s) => {
    if (s.box[2] < x0 || s.box[0] > x1 || s.box[3] < y0 || s.box[1] > y1) return false;
    let all = 0, within = 0;
    along(s, (x, y) => {
      all++;
      if (x > x0 && x < x1 && y > y0 && y < y1 && turns(X, Y, x, y)) within++;
    });
    return within > all / 2;
  });
}

/** How far a stroke or words reach, to the edge of the ink. */
export function extent(s) {
  if (s.kind === 'image') return s.box;
  const m = s.kind === 'text' ? 0 : s.w / 2;
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (x0, y0, x1 = x0, y1 = y0) => {
    b[0] = Math.min(b[0], x0 - m);
    b[1] = Math.min(b[1], y0 - m);
    b[2] = Math.max(b[2], x1 + m);
    b[3] = Math.max(b[3], y1 + m);
  };
  if (s.kind === 'text') for (const { box } of s.lines) visit(...box);
  else for (let i = 0; i < s.P.length; i += 3) visit(s.P[i], s.P[i + 1]);
  return b;
}

/** The same stroke or words in another place. The points stay exactly as far
 *  apart, however often it is moved. */
export function moved(s, dx, dy, id) {
  if (s.kind === 'image') return { ...s, id, box: s.box.map((v, i) => v + (i % 2 ? dy : dx)) };
  const snap = (v) => Math.round(v * s.q) / s.q; // to its own grid
  dx = snap(dx);
  dy = snap(dy);
  if (s.kind === 'text') return makeText({ ...s, id, x: s.x + dx, y: s.y + dy });
  const P = s.P.map((v, i) => (i % 3 === 2 ? v : snap(v + (i % 3 ? dy : dx))));
  const [x0, y0, x1, y1] = s.box;
  return { ...s, id, P, box: [x0 + dx, y0 + dy, x1 + dx, y1 + dy], path: null };
}

/** The same stroke or words, f times the size, with the point (ax, ay) staying put. */
export function scaled(s, f, ax, ay, id) {
  const x = (v) => ax + (v - ax) * f, y = (v) => ay + (v - ay) * f;
  if (s.kind === 'image') return { ...s, id, box: s.box.map((v, i) => i % 2 ? y(v) : x(v)) };
  const w = Math.round(s.w * f * 100) / 100, q = Math.max(4, Math.round(s.q / f)); // no finer than it was, or it takes more room
  if (s.kind === 'text') return makeText({ ...s, id, w, q, x: x(s.x), y: y(s.y), wide: Math.round(s.wide * f) });
  return makeStroke({ ...s, id, w, q, P: s.P.map((v, i) => (i % 3 === 2 ? v : i % 3 ? y(v) : x(v))) });
}

/** The points of a line, arrow, rectangle or ellipse drawn from one corner to the
 *  other. It is a stroke like any other. A point that is there twice makes a sharp
 *  corner. `even` is for squares, circles and slanted lines at 45 degrees; without it
 *  that still happens if it is nearly so. */
export function figure(name, [x0, y0], [x1, y1], w, zoom, even) {
  let dx = x1 - x0, dy = y1 - y0;
  const P = [], put = (x, y) => P.push(x, y, EVEN), step = 40 / zoom;
  // Not one long piece: how far a stroke may reach is worked out from its longest.
  const to = (ax, ay, bx, by) => {
    const n = Math.min(60, Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step)));
    for (let i = 0; i <= n; i++) put(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n);
  };
  if (name === 'line' || name === 'arrow') {
    const long = Math.hypot(dx, dy), angle = Math.atan2(dy, dx), part = even ? TAU / 8 : TAU / 4;
    const near = Math.round(angle / part) * part;
    if (even || Math.abs(angle - near) < 0.045) [dx, dy] = [Math.cos(near) * long, Math.sin(near) * long];
    const bx = x0 + dx, by = y0 + dy, a = Math.atan2(dy, dx);
    to(x0, y0, bx, by);
    if (name === 'arrow' && long) {
      const l = Math.min(long / 2, 10 / zoom + 3.5 * w);
      const barb = (turn) => [bx - Math.cos(a + turn) * l, by - Math.sin(a + turn) * l];
      to(bx, by, ...barb(0.5));
      to(...barb(0.5), bx, by);
      to(bx, by, ...barb(-0.5));
    }
    return P;
  }
  const a = Math.abs(dx), b = Math.abs(dy), side = Math.max(a, b);
  if (even || Math.abs(a - b) < side * 0.05) [dx, dy] = [(Math.sign(dx) || 1) * side, (Math.sign(dy) || 1) * side];
  if (name === 'box') {
    const bx = x0 + dx, by = y0 + dy;
    to(x0, y0, bx, y0);
    to(bx, y0, bx, by);
    to(bx, by, x0, by);
    to(x0, by, x0, y0);
    return P;
  }
  const rx = dx / 2, ry = dy / 2, n = Math.min(96, Math.max(24, Math.ceil(((a + b) * zoom) / 14)));
  // One step past a full turn, so the ends cannot be seen.
  for (let i = 0; i <= n + 1; i++) put(x0 + rx - rx * Math.cos((i * TAU) / n), y0 + ry - ry * Math.sin((i * TAU) / n));
  return P;
}

/* ---------- 8. Compact form for saving ---------- */

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** About five characters per point: whole-number steps from the last point. */
export function pack(s) {
  // live.js measures every stroke by the length of its sixth field.
  if (s.kind === 'image') return [3, 0, 0, s.z, s.q, s.asset.src, ...s.box];
  if (s.kind === 'text') return [2, s.color, s.w, s.z, s.q, s.text, s.x, s.y, s.wide];
  let text = '';
  const last = [0, 0, 0];
  s.P.forEach((v, i) => {
    const axis = i % 3;
    const n = Math.round(v * (axis === 2 ? 63 : s.q));
    const step = n - last[axis];
    last[axis] = n;
    let bits = step < 0 ? -step * 2 + 1 : step * 2;
    do {
      const low = bits % 32;
      bits = Math.floor(bits / 32);
      text += ABC[bits ? low + 32 : low];
    } while (bits);
  });
  const d = [s.kind === 'hl' ? 1 : 0, s.color, s.w, s.z, s.q, text];
  return s.kind === 'ball' ? [...d, 1] : d;
}

/** The stroke again, or null if this is not one: on a shared board it can have
 *  come from anywhere. */
export function unpack(id, d) {
  const [kind, color, w, z, q, text, ball] = Array.isArray(d) ? d : [];
  if (kind === 3) {
    const box = d.slice(6);
    if (box.length !== 4 || !box.every((v) => Number.isFinite(v) && Math.abs(v) < 1e7)) return null;
    if (box[2] <= box[0] || box[3] <= box[1] || !Number.isFinite(z) || Math.abs(z) >= 1e15) return null;
    if (!Number.isInteger(q) || q < 4 || q > 128 || !validImage(text)) return null;
    return { id, kind: 'image', z, q, asset: { src: text }, box, P: [] };
  }
  if (typeof text !== 'string' || !(w > 0 && w < 200 && q > 0 && Math.abs(z) < 1e15)) return null;
  const hl = kind === 1;
  if (![0, 1, 2].includes(kind) || ![0, 1, 2, 3, 4].slice(0, hl ? 4 : 5).includes(color)) return null;
  if (kind === 2) {
    const [x, y, wide] = d.slice(6);
    if (![x, y, wide].every((v) => typeof v === 'number' && Math.abs(v) < 1e7) || !text.trim()) return null;
    return makeText({ id, color, w, z, q, x, y, wide, text: text.slice(0, 2 * LONGEST) });
  }
  const P = [], last = [0, 0, 0];
  let bits = 0, size = 1;
  for (const ch of text) {
    const v = ABC.indexOf(ch);
    bits += (v % 32) * size;
    size *= 32;
    if (v >= 32) continue;
    const axis = P.length % 3;
    last[axis] += bits % 2 ? -(bits - 1) / 2 : bits / 2;
    P.push(last[axis] / (axis === 2 ? 63 : q));
    bits = 0;
    size = 1;
  }
  if (!P.length || P.length % 3 || !P.every((v) => Math.abs(v) < 1e7)) return null;
  return makeStroke({ id, kind: hl ? 'hl' : ball ? 'ball' : 'pen', color, w, z, q, P });
}
