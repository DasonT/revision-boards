// The loop you draw around things to select them, and the frame around what is
// selected. Both lie over the board. Which strokes are selected is up to board.js.

import { ME } from './board.js';
import { extent } from './ink.js';

const ROOM = 11; // px between the frame and what is in it
const LEAST = 48; // px across, so that even a dot can be taken hold of

export class Lasso {
  drawn = []; // the loop so far, on the board
  far = 0; // px it has been from where it began

  #from = null;
  #last = null;
  #line = '';
  #around = null; // what the frame goes around, on the board

  constructor(loop, frame, board) {
    this.loop = loop;
    this.frame = frame;
    this.board = board;
  }

  /* ----- the loop ----- */

  begin(x, y) {
    this.drawn = [];
    this.far = 0;
    this.#from = [x, y];
    this.#last = null;
    this.#line = '';
    this.add(x, y);
    this.loop.toggleAttribute('hidden', false);
  }

  add(x, y) {
    if (this.#last && Math.hypot(x - this.#last[0], y - this.#last[1]) < 2) return;
    this.#last = [x, y];
    this.far = Math.max(this.far, Math.hypot(x - this.#from[0], y - this.#from[1]));
    this.drawn.push(this.board.toBoard(x, y));
    this.#line += `${this.#line ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    this.loop.firstElementChild.setAttribute('d', this.#line);
  }

  end() {
    this.loop.toggleAttribute('hidden', true);
  }

  /* ----- the frame ----- */

  /** After something else was selected. */
  fit() {
    const all = this.board.selection.map(extent);
    this.#around = all.length ? all.reduce((a, b) => a.map((v, i) => Math[i < 2 ? 'min' : 'max'](v, b[i]))) : null;
    this.place();
  }

  /** After the board moved, or what is selected did. */
  place() {
    const r = this.#rect(), { style } = this.frame;
    this.frame.hidden = !r;
    if (!r) return;
    style.transform = `translate(${r[0]}px, ${r[1]}px)`;
    style.width = `${r[2]}px`;
    style.height = `${r[3]}px`;
  }

  /** Is this point of the screen on the corner that resizes it? */
  grips(px, py, reach) {
    const r = this.#rect();
    return !!r && Math.hypot(px - r[0] - r[2], py - r[1] - r[3]) < reach;
  }

  /** What the frame goes around, on the board. */
  get around() {
    return this.#around;
  }

  /** Is this point of the screen inside it? */
  has(px, py) {
    const r = this.#rect();
    return !!r && px > r[0] && py > r[1] && px < r[0] + r[2] && py < r[1] + r[3];
  }

  /** Its left and top edge, width and height, in px. */
  #rect() {
    if (!this.#around) return null;
    const { x = 0, y = 0, f = 1 } = this.board.held.get(ME) ?? {}, [x0, y0, x1, y1] = this.#around;
    const [a, b] = this.board.fromBoard(x0 * f + x, y0 * f + y), [c, d] = this.board.fromBoard(x1 * f + x, y1 * f + y);
    const w = Math.max(LEAST, c - a + 2 * ROOM), h = Math.max(LEAST, d - b + 2 * ROOM);
    return [(a + c - w) / 2, (b + d - h) / 2, w, h];
  }
}
