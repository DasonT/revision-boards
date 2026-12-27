// The box you type in. It lies over the board with every letter where the
// finished words will be, so nothing moves when you are done.

import { SURFACES } from './board.js';
import { WRAP, clean, lineHeight, makeText, typeface } from './text.js';

export class Editor {
  at = null; // what is being typed: words as text.js describes them
  past = []; // how the words were before each run of typing
  future = [];

  #now = null; // { text, cursor }
  #step = 0; // how many letters the last change added
  #when = 0;
  #letters = document.createTextNode('');
  #range = document.createRange();

  /** `box` holds a text area, and a hidden copy of what is in it. The copy is as
   *  large as its words, and unlike a text area it can tell where lines break. */
  constructor(box, board) {
    this.box = box;
    this.board = board;
    [this.area, this.copy, this.grip] = box.children;
    this.copy.append(this.#letters);
  }

  open(at, text, cursor) {
    this.at = at;
    this.area.value = text;
    this.#now = { text, cursor };
    this.#step = 0;
    this.box.hidden = false;
    this.fit();
    this.area.focus({ preventScroll: true });
    this.area.setSelectionRange(cursor, cursor);
    this.reveal();
  }

  close() {
    this.at = null;
    this.past = [];
    this.future = [];
    this.box.hidden = true;
  }

  /** Something was typed. A run of letters is undone in one go. */
  typed() {
    const now = { text: this.area.value, cursor: this.area.selectionEnd }, when = performance.now();
    const step = now.text.length - this.#now.text.length;
    if (when - this.#when > 1000 || Math.abs(step) !== 1 || step !== this.#step) this.past.push(this.#now);
    this.future = [];
    this.#now = now;
    this.#step = step;
    this.#when = when;
  }

  /** Undo or redo a run. Returns false if there is none. */
  step(from, to) {
    if (!from.length) return false;
    to.push(this.#now);
    this.#now = from.pop();
    this.#step = 0;
    this.area.value = this.#now.text;
    this.area.setSelectionRange(this.#now.cursor, this.#now.cursor);
    return true;
  }

  get empty() {
    return !this.area.value.trim();
  }

  /** After the words, their size or their colour changed. */
  fit() {
    const { at, area, copy, box } = this;
    box.style.font = typeface(at.w);
    box.style.lineHeight = `${lineHeight(at.w)}px`;
    box.style.color = SURFACES[this.board.surface].ink[at.color];
    copy.style.maxWidth = `${at.wide}px`;
    this.#letters.data = `${area.value || area.placeholder}\u200b`; // or a new line at the end would not count
    area.style.width = `${Math.min(at.wide, copy.offsetWidth + at.w)}px`;
    area.style.height = `${copy.offsetHeight}px`;
    area.scrollTop = 0;
    this.place();
  }

  /** After the board moved. */
  place() {
    if (!this.at) return;
    const { zoom } = this.board, [x, y] = this.board.fromBoard(this.at.x, this.at.y);
    this.area.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
    this.box.style.setProperty('--px', `${1 / zoom}px`);
    const [gx, gy] = this.#corner();
    this.grip.style.transform = `translate(${gx}px, ${gy}px)`;
  }

  /** Where the handle that resizes the words is: just off them, as a touch on the
   *  words themselves is about the cursor. */
  #corner() {
    const { zoom } = this.board, [x, y] = this.board.fromBoard(this.at.x, this.at.y);
    return [x + parseFloat(this.area.style.width) * zoom + 12, y + parseFloat(this.area.style.height) * zoom + 12];
  }

  /** Is this point of the screen on it? */
  grips(px, py, reach) {
    if (!this.at) return false;
    const [x, y] = this.#corner();
    return Math.hypot(px - x, py - y) < reach;
  }

  /** Is this point of the screen on the frame around the words, or close to it? */
  near(px, py) {
    if (!this.at) return false;
    const { left, top, right, bottom } = this.area.getBoundingClientRect(), m = 24;
    return px > left - m && px < right + m && py > top - m && py < bottom + m;
  }

  /** Put the words somewhere else on the board. */
  move(x, y) {
    Object.assign(this.at, { x, y });
    this.place();
  }

  /** The words as they stand. */
  read() {
    return makeText({ ...this.at, text: this.#wrapped() });
  }

  /** With WRAP wherever a line is full. */
  #wrapped() {
    let out = '', row = null; // how far down the last letter was
    const newRow = (i, n) => {
      const { top, height } = this.#rect(i, n), before = row;
      if (height) row = top;
      return before !== null && row > before + 1;
    };
    for (const { 0: bit, index } of this.area.value.matchAll(/\s+|\S+/g)) {
      if (!bit.trim()) {
        if (bit.includes('\n')) row = null;
      } else {
        if (newRow(index, 1)) out += WRAP;
        if (this.#rect(index + bit.length - 1, 1).top > row + 1) {
          // Too long for one line, or in a language without spaces.
          let i = index;
          for (const letter of bit) {
            if (newRow(i, letter.length)) out += WRAP;
            out += clean(letter);
            i += letter.length;
          }
          continue;
        }
      }
      out += clean(bit);
    }
    return out;
  }

  #rect(i, n) {
    this.#range.setStart(this.#letters, i);
    this.#range.setEnd(this.#letters, i + n);
    return this.#range.getBoundingClientRect();
  }

  /** Move the board if the cursor is out of sight, or under an on-screen keyboard. */
  reveal() {
    if (!this.at) return;
    scrollTo(0, 0); // iPadOS shifts the whole page to clear the keyboard, rail and all
    const { board, at, area } = this, { zoom, view } = board, h = lineHeight(at.w) * zoom;
    const i = area.value ? area.selectionEnd : 0, after = this.#rect(i, 1);
    const letter = after.height || !i ? after : this.#rect(i - 1, 1);
    const corner = this.copy.getBoundingClientRect(), [px, py] = board.fromBoard(at.x, at.y);
    const x = px + ((letter === after ? letter.left : letter.right) - corner.left) * zoom;
    const y = py + Math.floor((letter.top - corner.top) / lineHeight(at.w) + 0.5) * h;
    const w = innerWidth, foot = (window.visualViewport?.height ?? innerHeight) - 20;
    const head = document.getElementById('rail').offsetHeight + 12;
    const dx = x > w - 24 ? x - w + 90 : x < 16 ? x - 60 : 0;
    const dy = y + h > foot ? y + h - foot : y < head ? y - head : 0;
    if (dx || dy) board.glide({ zoom, x: view.x + dx / zoom, y: view.y + dy / zoom });
  }
}
