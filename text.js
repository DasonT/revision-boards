// Typed words. They are kept, shared, rubbed out and exported just like strokes:
//
//   { id, kind: 'text', color, w, z, q, x, y, wide, text }
//     w      size of the letters at 100% zoom
//     x, y   top left corner
//     wide   where a long line wraps
//     text   what it says, with WRAP wherever a line was full. Letters are a little
//            wider on some devices than on others, so the lines are saved as they
//            were broken when it was typed, and look the same to everyone.

export const WRAP = '\v';
export const LONGEST = 5000; // characters

export const typeface = (size) => `500 ${size}px ui-rounded, 'SF Pro Rounded', system-ui, "STIX Two Math", sans-serif`;
export const lineHeight = (size) => Math.round(size * 1.4);
export const plain = (s) => s.text.replaceAll(WRAP, '');

/** Without control codes and broken characters, which a database may refuse. */
export const clean = (text) => text.replace(/\t/g, '    ').replace(/(?!\n)\p{Cc}|\p{Cs}/gu, '');

/** Set letters exactly as the page does, also in how close they stand. */
function setType(ctx, size) {
  ctx.font = typeface(size);
  ctx.fontKerning = 'normal';
}

let ruler = null;
function widthOf(text, size) {
  ruler ??= document.createElement('canvas').getContext('2d');
  setType(ruler, size);
  return ruler.measureText(text).width;
}

/** Works out the lines, and the space they take up. */
export function makeText(s) {
  const x = Math.round(s.x * s.q) / s.q, y = Math.round(s.y * s.q) / s.q, h = lineHeight(s.w);
  const lines = s.text.split(/[\n\v]/).map((text, i) => ({
    text,
    box: [x, y + i * h, x + widthOf(text.trimEnd(), s.w), y + (i + 1) * h],
  }));
  const m = s.w * 0.4; // room for tall signs, and letters that lean over the edge
  const right = Math.max(...lines.map(({ box }) => box[2]));
  return { ...s, kind: 'text', x, y, P: [], lines, box: [x - m, y - m, right + m, y + lines.length * h + m] };
}

/** Which letter a point on the words is nearest to, to put the cursor there. */
export function letterAt(s, [x, y]) {
  const n = Math.max(0, Math.min(s.lines.length - 1, Math.floor((y - s.y) / lineHeight(s.w))));
  const { text } = s.lines[n], from = s.lines.slice(0, n).reduce((sum, line) => sum + line.text.length + 1, 0);
  let i = 0;
  while (i < text.length && s.x + (widthOf(text.slice(0, i), s.w) + widthOf(text.slice(0, i + 1), s.w)) / 2 < x) i++;
  return s.text.slice(0, from + i).replaceAll(WRAP, '').length;
}

const bases = new Map();

/** How far below the top of a line its letters stand, in whole dots of the screen.
 *  Only the page itself knows, and words must not jump when you finish typing. */
export function baseline(size) {
  if (!bases.has(size)) {
    const line = document.createElement('div');
    line.style.cssText = `position:absolute;visibility:hidden;font:${typeface(size)};line-height:${lineHeight(size)}px`;
    line.innerHTML = '<i style="display:inline-block"></i>x';
    document.body.append(line);
    const foot = line.firstChild.getBoundingClientRect().bottom - line.getBoundingClientRect().top;
    bases.set(size, Math.round(foot * devicePixelRatio) / devicePixelRatio);
    line.remove();
  }
  return bases.get(size);
}

export function drawText(ctx, { w, lines }, color) {
  setType(ctx, w);
  ctx.fillStyle = color;
  for (const { text, box } of lines) ctx.fillText(text, box[0], box[1] + baseline(w));
}
