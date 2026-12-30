import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { makeStroke, pack } from '../ink.js';
import { ORDER_ID, PAGE, PageOrder } from '../notebook.js';

globalThis.matchMedia = () => ({ matches: false });
const { makeBackup, paths } = await import('../backup.js');

const line = (y) => pack(makeStroke({ kind: 'ball', z: 1, w: 2, q: 16, color: 1, P: [30, y, .5, 40, y, .5] }));
const folders = [{ id: 2, name: 'Week ε', inside: 1 }, { id: 1, name: 'Analysis' }, { id: 3, name: 'Empty' }];
const board = { id: 'book', kind: 'notebook', name: 'Limits', folder: 2, n: 2 };

// Read back the stored entries using the ZIP directory at the end of the file.
async function contents(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer()), end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  let at = bytes.readUInt32LE(end + 16);
  const files = new Map();
  while (at < end) {
    assert.equal(bytes.readUInt32LE(at), 0x02014b50);
    assert.equal(bytes.readUInt16LE(at + 8), 0x800);
    const width = bytes.readUInt16LE(at + 28), name = bytes.toString('utf8', at + 46, at + 46 + width);
    const start = bytes.readUInt32LE(at + 42), data = start + 30 + width;
    assert.equal(bytes.readUInt32LE(start), 0x04034b50);
    assert.equal(bytes.toString('utf8', start + 30, data), name);
    const file = bytes.subarray(data, data + bytes.readUInt32LE(at + 24));
    assert.equal(crc32(file), bytes.readUInt32LE(at + 16));
    files.set(name, file.toString('utf8'));
    at += 46 + width;
  }
  assert.equal(files.size, bytes.readUInt16LE(end + 10));
  return files;
}

test('paths keep folders, avoid collisions on case-insensitive disks and cannot escape the ZIP', () => {
  const { directories, files } = paths([...folders,
    { id: 4, name: 'analysis' }, { id: 5, name: '..', inside: 4 }, { id: 6, name: 'Example.pdf' },
  ], [board, { ...board, name: 'limits' }, { name: 'Example' }, { name: '/CON' }, { folder: 5, name: '../a\\b' }]);
  assert.deepEqual(directories, ['Analysis/', 'Analysis/Week ε/', 'Empty/', 'analysis (2)/', 'analysis (2)/Untitled/', 'Example.pdf/']);
  assert.deepEqual(files.slice(0, 4), ['Analysis/Week ε/Limits.pdf', 'Analysis/Week ε/limits (2).pdf', 'Example (2).pdf', '_CON.pdf']);
  for (const path of files) assert.doesNotMatch(path, /(^|\/)\.\.\/|\\|^\//);
});

test('backup reads the whole book, preserves blank pages and includes pending edits and local boards', async () => {
  const local = { id: 'here', name: 'Local', kind: 'board', n: 1, unsaid: { folder: 1 } };
  const shelf = {
    list: () => [local, { ...board, online: true }],
    about: () => ({ waiting: true }),
    ink: async (id) => id === 'here' ? [{ id: 'x', d: line(42) }] : [
      { id: 'a', u: 2, d: null }, { id: 'b', u: 1, d: line(2600) }, { id: 'old', d: line(6000) },
    ],
  };
  const reads = [];
  const ask = async (call, args) => {
    if (call === 'board_mine') return { boards: [board], folders, trash: [{ id: 'bin' }] };
    reads.push([call, args]);
    const reply = { made: 86, forgot: 4, now: 7, n: 2 };
    if (args.since === 0) return { ...reply, all: true, v: 5, s: [['a', 1, line(8000)], ['gone', 3, line(9300)]] };
    return { ...reply, v: 7, s: [['gone', 6, null], ['c', 7, line(80)]] };
  };
  const progress = [];
  const { data, missed, count } = await makeBackup(shelf, ask, 'white', (...p) => progress.push(p));
  assert.equal(missed, 0);
  assert.equal(count, 2);
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
  assert.deepEqual(reads, [
    ['board_sync', { board: 'book', since: 0, made: null, forgot: null }],
    ['board_sync', { board: 'book', since: 5, made: 86, forgot: 4 }],
  ]);
  const files = await contents(data);
  assert.deepEqual([...files.keys()], ['Analysis/', 'Analysis/Week ε/', 'Empty/', 'Analysis/Week ε/Limits.pdf', 'Analysis/Local.pdf']);
  assert.match(files.get('Analysis/Week ε/Limits.pdf'), /Type\/Pages\/Count 3\b/);
  assert.match(files.get('Analysis/Local.pdf'), /Type\/Pages\/Count 1\b/);
});

test('a backup honours reordered sheets and trailing blanks, including an offline change', async () => {
  const order = new PageOrder([8, 0, 2, 1], 9);
  const shelf = {
    list: () => [{ ...board, online: true }],
    about: () => ({ waiting: true }),
    ink: async () => [{ id: ORDER_ID, u: 1, d: order.pack() }],
  };
  const ask = async (call) => call === 'board_mine' ? { boards: [board], folders } : {
    made: 86, now: 2, v: 2, n: 2,
    s: [['a', 1, line(8 * PAGE.step + 120)], [ORDER_ID, 2, new PageOrder([0, 8], 9).pack()]],
  };
  const { data, missed } = await makeBackup(shelf, ask, 'white', () => {});
  assert.equal(missed, 0);
  assert.match((await contents(data)).get('Analysis/Week ε/Limits.pdf'), /Type\/Pages\/Count 4\b/);
});

test('a broken or inaccessible document cannot silently turn into a blank PDF', async () => {
  const boards = [board, { id: 'blank', name: 'Blank' }, { id: 'lost', name: 'Revoked' }];
  const ask = async (call, args) => {
    if (call === 'board_mine') return { boards, folders };
    if (args.board === 'lost') throw new Error('Access revoked');
    return { made: 1, v: 1, now: 1, n: args.board === 'blank' ? 0 : 2, s: [] };
  };
  const { data, count, missed } = await makeBackup({ list: () => [], about: () => null }, ask, 'white', () => {});
  assert.equal(count, 1);
  assert.equal(missed, 2);
  const files = await contents(data);
  assert.match(files.get('Backup errors.txt'), /Analysis\/Week ε\/Limits.pdf\r\nRevoked.pdf/);
  assert.match(files.get('Blank.pdf'), /Type\/Pages\/Count 1\b/);
});
