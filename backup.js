// A read-only PDF snapshot of the library. It doesn't open boards, change the
// view, join live rooms or replace anything kept on this device.
import { inOrder, pageCount } from './board.js';
import { toPdf } from './export.js';
import { unpack } from './ink.js';
import { ORDER_ID, PageOrder } from './notebook.js';
import { Zip } from './zip.js';

// Windows, macOS and Linux all need to be able to unpack these. A slash in a
// title must never create a directory, nor two identical titles lose a file.
function safe(title) {
  let name = title.normalize('NFC').replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ').trim();
  // Leave room for a suffix even if a title is entirely four-byte characters.
  if (new TextEncoder().encode(name).length > 235) name = Array.from(name).slice(0, 58).join('');
  name = name.replace(/^[. ]+|[. ]+$/g, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) name = '_' + name;
  return name || 'Untitled';
}

export function paths(folders, boards) {
  const used = new Set(['backup errors.txt']);
  const choose = (parent, title, end) => {
    const base = parent + safe(title);
    let path = base + end;
    for (let n = 2; used.has(path.toLowerCase()); n++) path = base + ' (' + n + ')' + end;
    used.add(path.toLowerCase());
    return path;
  };
  const byId = new Map(folders.map((f) => [f.id, f])), dirs = new Map();
  function folder(id) {
    if (!byId.has(id)) return '';
    if (!dirs.has(id)) {
      const { inside, name } = byId.get(id);
      dirs.set(id, choose(folder(inside), name, '') + '/');
    }
    return dirs.get(id);
  }
  for (const f of folders) folder(f.id);
  return {
    directories: [...dirs.values()],
    files: boards.map((b) => choose(folder(b.folder), b.name || (b.kind === 'notebook' ? 'Untitled notebook' : 'Untitled whiteboard'), '.pdf')),
  };
}

async function pdf(b, shelf, ask, surface) {
  const ink = new Map();
  const rows = b.local || shelf.about(b.id)?.waiting ? await shelf.ink(b.id, null) : [];
  if (!rows) throw new Error('Could not read local changes');
  let paper = b.paper;
  if (!b.local) {
    // One reply may contain only the first 1,500 strokes. Keep the same
    // cursor as live sync, including deletions made while the list arrives.
    let since = 0, made = null, forgot = null;
    for (;;) {
      const r = await ask('board_sync', { board: b.id, since, made, forgot });
      if (r.made == null || (since && (r.all || r.made !== made || r.v <= since))) throw new Error('Board changed during backup');
      if (r.settings?.paper) paper = r.settings.paper;
      for (const [id, , d] of r.s) d ? ink.set(id, d) : ink.delete(id);
      if (r.v === r.now) {
        if (ink.size !== r.n) throw new Error('Incomplete board');
        break;
      }
      if (r.v <= since) throw new Error('Incomplete board');
      since = r.v;
      made = r.made;
      forgot = r.forgot;
    }
  }
  for (const { id, d, u } of rows) {
    if (b.local || u) d ? ink.set(id, d) : ink.delete(id);
  }
  if (b.local && b.n !== ink.size) throw new Error('Incomplete local board');
  const order = PageOrder.read(b.kind === 'notebook' && ink.get(ORDER_ID));
  if (!order) throw new Error('Unreadable page order');
  ink.delete(ORDER_ID);
  const strokes = [];
  for (const [id, d] of ink) {
    const s = unpack(id, d);
    if (!s) throw new Error('Unreadable stroke');
    const visible = order.display(s);
    if (visible) strokes.push(visible);
  }
  return toPdf({ strokes: strokes.sort(inOrder), kind: b.kind, pages: Math.max(pageCount(strokes), order.slots.length + 1), paper: b.unsaid?.paper ?? paper ?? 'plain', surface });
}

export async function makeBackup(shelf, ask, surface, progress) {
  const online = await ask('board_mine');
  const known = new Set([...online.boards, ...(online.trash ?? [])].map((b) => b.id));
  const boards = online.boards.map((b) => {
    const unsaid = shelf.about(b.id)?.unsaid;
    return { ...b, unsaid, name: unsaid?.name ?? b.name };
  });
  for (const b of shelf.list()) {
    if (!known.has(b.id) && !b.online && !b.made) boards.push({ ...b, local: true, folder: b.folder ?? b.unsaid?.folder });
  }
  const { directories, files } = paths(online.folders, boards);
  const zip = new Zip(), failed = [];
  for (const path of directories) await zip.add(path);
  for (const [i, b] of boards.entries()) {
    progress(i + 1, boards.length);
    // One document at a time, with a chance for the page to update in between.
    await new Promise((done) => setTimeout(done, 0));
    let file;
    try {
      file = await pdf(b, shelf, ask, surface);
    } catch {
      failed.push(files[i]);
      continue;
    }
    await zip.add(files[i], file);
  }
  const count = boards.length - failed.length;
  if (failed.length) {
    const message = ['These PDFs could not be created. Please back up again.', '', ...failed].join('\r\n');
    await zip.add('Backup errors.txt', new Blob([message]));
  }
  const data = count || (directories.length && !failed.length) ? zip.finish() : null;
  return { data, count, missed: failed.length };
}
