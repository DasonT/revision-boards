// Each sheet keeps its original vertical strip in storage. Moving a page
// changes one small record, even if it contains thousands of strokes.
import { moved } from './ink.js';

// A4. The step is a multiple of both rulings, so the lines stay in step.
export const PAGE = { w: 840, h: 1188, step: 1260 };
export const ORDER_ID = '@pages'; // reserved, outside the alphabet of stroke IDs
const LIMIT = Math.floor(1e7 / PAGE.step); // the coordinate limit in unpack()

// Keep a single object together if it straddles the gap between two sheets.
export const sheetOf = ({ box }) => Math.max(0, Math.floor(((box[1] + box[3]) / 2 + (PAGE.step - PAGE.h) / 2) / PAGE.step));

export class PageOrder {
  constructor(slots = [], next = 0) {
    this.slots = slots;
    this.next = next;
    this.positions = new Map(slots.map((slot, i) => [slot, i]));
  }

  // Pages written by scrolling onto the spare sheet follow the explicit
  // order. An existing notebook with no record is just 0, 1, 2, ...
  slot(i) {
    return this.slots[i] ?? this.next + i - this.slots.length;
  }

  index(slot) {
    return slot < this.next ? this.positions.get(slot) : this.slots.length + slot - this.next;
  }

  // Move an object from one layout to another without changing its identity.
  // Missing slots belong to deleted pages whose removals may still be syncing.
  display(s, from) {
    if (!s || (!this.next && !from?.next)) return s;
    const i = sheetOf(s), j = this.index(from ? from.slot(i) : i);
    if (j === undefined) return null;
    return i === j ? s : moved(s, 0, (j - i) * PAGE.step, s.id);
  }

  store(s) {
    if (!this.next) return s;
    const i = sheetOf(s), slot = this.slot(i);
    return slot === i ? s : moved(s, 0, (slot - i) * PAGE.step, s.id);
  }

  edit(count, action, i, to) {
    const slots = Array.from({ length: count }, (_, n) => this.slot(n));
    let next = this.slot(count);
    if (action === 'insert') {
      if (next >= LIMIT) throw new RangeError('Notebook full');
      slots.splice(i, 0, next++);
    } else if (action === 'delete') slots.splice(i, 1);
    else if (action === 'move') slots.splice(to, 0, ...slots.splice(i, 1));
    else if (action === 'swap') [slots[i], slots[to]] = [slots[to], slots[i]];
    return new PageOrder(slots, next);
  }

  // Use the normal sync queue, including offline edits and undo. As with
  // packed ink, the sixth field holds the variable-length part of the record.
  pack() {
    return [4, 0, 0, 0, 0, JSON.stringify([this.next, ...this.slots])];
  }

  static read(d) {
    if (!d) return new PageOrder();
    if (d[0] !== 4 || typeof d[5] !== 'string' || d[5].length > LIMIT * 6) return null;
    try {
      const [next, ...slots] = JSON.parse(d[5]);
      if (!Number.isInteger(next) || next < 0 || next > LIMIT || slots.length > next ||
          !slots.every((s) => Number.isInteger(s) && s >= 0 && s < next) || new Set(slots).size !== slots.length) return null;
      return new PageOrder(slots, next);
    } catch {
      return null;
    }
  }
}
