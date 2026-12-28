// Who can do what, checked against the real database script.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeDb } from './db.js';

const { db, user, call, mayJoin, as } = await makeDb();
const [ann, bob, cat] = await Promise.all(['ann@x.test', 'bob@x.test', 'cat@x.test'].map((e) => user(e).then((u) => u.id)));
const id = (c) => c.repeat(22);
const ink = [['s1', ['b', 0, 2, 16, 1, 'abc']]];
const no = (code) => (e) => e.code === code;
const make = (who, board, more) => call(who, 'board_sync', { board, adds: ink, settings: { name: 'Analysis', paper: 'lined', ...more } });

test('a board belongs to whoever starts it, and nobody else can open it', async () => {
  const r = await make(ann, id('a'), { kind: 'notebook' });
  assert.equal(r.settings.kind, 'notebook');
  assert.equal((await call(ann, 'board_mine')).boards[0].role, 'owner');
  assert.equal((await call(bob, 'board_mine')).boards.length, 0);
  for (const [name, args] of [
    ['board_sync', {}], ['board_sync', { adds: [['x', ['b']]] }], ['board_sync', { dels: ['s1'] }], ['board_share', {}], ['board_people', {}],
    ['board_answer', { person: bob, yes: true }], ['board_remove', { person: ann }], ['board_delete', {}],
    ['board_set_preview', { src: 'data:image/png;base64,AA' }],
  ]) await assert.rejects(call(bob, name, { board: id('a'), ...args }), no('PT403'), name);
  assert.deepEqual(await call(bob, 'board_previews', { boards: [id('a')] }), []);
});

test('nothing works without signing in, and no table can be read directly', async () => {
  for (const name of ['board_mine', 'board_sync']) await assert.rejects(call(null, name, name === 'board_sync' ? { board: id('a') } : {}), no('42501'));
  for (const t of ['boards', 'strokes', 'members', 'requests', 'folders']) await assert.rejects(as(bob, (tx) => tx.query(`select * from whiteboard.${t}`)), no('42501'));
});

test('a code only asks; the owner lets people in, and can take them off', async () => {
  const board = id('a'), code = await call(ann, 'board_share', { board });
  assert.match(code, /^[BCDFGHJKLMNPQRSTVWXYZ]{6}$/);
  assert.equal(await call(ann, 'board_share', { board }), code);
  assert.deepEqual(await call(bob, 'board_ask', { code: code.toLowerCase() }), { state: 'waiting' });
  await assert.rejects(call(bob, 'board_sync', { board }), no('PT403'));
  assert.deepEqual((await call(bob, 'board_mine')).asked, [code]);
  assert.equal((await call(ann, 'board_mine')).wanting[0].email, 'bob@x.test');
  await assert.rejects(call(bob, 'board_answer', { board, person: bob, yes: true }), no('PT403'));

  await call(ann, 'board_answer', { board, person: bob, yes: true });
  assert.equal((await call(bob, 'board_sync', { board })).s.length, 1);
  assert.equal((await call(bob, 'board_ask', { code })).id, board);

  // A co-owner writes, but does not decide who joins.
  await call(cat, 'board_ask', { code });
  assert.deepEqual((await call(bob, 'board_people', { board })).wanting, []);
  await assert.rejects(call(bob, 'board_answer', { board, person: cat, yes: true }), no('PT403'));
  await assert.rejects(call(bob, 'board_remove', { board, person: ann }), no('PT403'));
  await assert.rejects(call(bob, 'board_delete', { board }), no('PT403'));
  await call(ann, 'board_answer', { board, person: cat, yes: false });
  assert.deepEqual(await call(cat, 'board_ask', { code }), { state: 'declined' });
  await call(ann, 'board_answer', { board, person: cat, yes: false });
  await assert.rejects(call(cat, 'board_sync', { board }), no('PT403'));

  const { room } = await call(bob, 'board_sync', { board }), topic = `board:${board}:${room}`;
  assert.equal(await mayJoin(bob, topic), true);
  assert.equal(await mayJoin(cat, topic), false);
  assert.equal(await mayJoin(null, topic), false);
  await call(ann, 'board_remove', { board, person: bob });
  await assert.rejects(call(bob, 'board_sync', { board }), no('PT403'));
  assert.equal(await mayJoin(bob, topic), false);
  const now = `board:${board}:${(await call(ann, 'board_sync', { board })).room}`;
  assert.notEqual(now, topic);
  assert.equal(await mayJoin(ann, now), true);
  await call(ann, 'board_remove', { board }); // an owner cannot leave by accident
  assert.equal((await call(ann, 'board_people', { board })).members.length, 1);
});

test('nobody can be let in without having asked', async () => {
  await call(ann, 'board_answer', { board: id('a'), person: cat, yes: true }); // cat was declined, and did ask
  await call(ann, 'board_remove', { board: id('a'), person: cat });
  await call(ann, 'board_answer', { board: id('a'), person: cat, yes: true });
  await assert.rejects(call(cat, 'board_sync', { board: id('a') }), no('PT403'));
});

test('guessing codes gets nowhere', async () => {
  for (let i = 0; i < 20; i++) assert.equal((await call(cat, 'board_ask', { code: 'zzzzzz' })).state, 'none');
  assert.equal((await call(cat, 'board_ask', { code: 'zzzzzz' })).state, 'slow');
});

test('folders are personal, nest, and never lose what is in them', async () => {
  const maths = await call(bob, 'board_folder', { name: ' Maths ' });
  const year = await call(bob, 'board_folder', { name: 'Year 1', inside: maths });
  await make(bob, id('b'), { folder: year });
  const at = async () => (await call(bob, 'board_mine')).boards.find((b) => b.id === id('b')).folder;
  assert.equal(await at(), year);
  await assert.rejects(call(bob, 'board_file', { folder: maths, into_folder: year }), no('PT400'));
  await assert.rejects(call(bob, 'board_file', { folder: maths, into_folder: maths }), no('PT400'));
  await assert.rejects(call(ann, 'board_file', { board: id('a'), into_folder: maths }), no('PT400'));
  await call(ann, 'board_unfolder', { folder: maths });
  assert.equal(await call(ann, 'board_folder', { name: 'Mine now', folder: maths }), null);
  await call(bob, 'board_unfolder', { folder: year });
  assert.equal(await at(), maths);
  await call(bob, 'board_file', { board: id('b'), into_folder: null });
  assert.equal(await at(), null);
  assert.deepEqual((await call(bob, 'board_mine')).folders.map((f) => f.name), ['Maths']);
});

test('only the owner sees Trash and restoring brings back the folder, sharing and ink', async () => {
  const board = id('b'), folder = (await call(bob, 'board_mine')).folders[0].id;
  await call(bob, 'board_file', { board, into_folder: folder });
  const code = await call(bob, 'board_share', { board });
  await call(ann, 'board_ask', { code });
  await call(bob, 'board_answer', { board, person: ann, yes: true });
  await call(bob, 'board_set_preview', { board, src: 'data:image/png;base64,AAAA' });
  await call(bob, 'board_delete', { board });
  const mine = await call(bob, 'board_mine'), theirs = await call(ann, 'board_mine');
  assert.equal(mine.boards.length, 0);
  assert.equal(mine.trash[0].id, board);
  assert.equal(mine.trash[0].name, 'Analysis');
  assert.equal(theirs.trash.length, 0);
  assert(!theirs.boards.some((b) => b.id === board));
  assert.deepEqual(await call(ann, 'board_previews', { boards: [board] }), []);
  assert.equal((await call(bob, 'board_previews', { boards: [board] })).length, 1);
  await assert.rejects(call(bob, 'board_sync', { board, adds: ink }), no('PT403'));
  await assert.rejects(call(ann, 'board_delete', { board, undo: true }), no('PT403'));
  await assert.rejects(call(ann, 'board_purge', { board, trashed_at: mine.trash[0].trashed }), no('PT403'));
  await db.query(`update whiteboard.boards set gone = now() - interval '31 days' where id = $1`, [board]);
  await call(null, 'board_awake');
  await call(bob, 'board_delete', { board, undo: true });
  assert.equal((await call(ann, 'board_sync', { board })).n, 1);
  const restored = await call(bob, 'board_mine');
  assert.equal(restored.boards[0].folder, folder);
  assert.deepEqual(restored.trash, []);
});

test('permanent deletion requires the current Trash entry and prevents revival', async () => {
  const board = id('b');
  const trash = async () => {
    await call(bob, 'board_delete', { board });
    const [item] = (await call(bob, 'board_mine')).trash;
    return { board, trashed_at: item.trashed };
  };
  const old = await trash();
  await call(bob, 'board_delete', { board, undo: true });
  await assert.rejects(call(bob, 'board_purge', old), no('PT403'));
  await assert.rejects(call(bob, 'board_purge', { board, trashed_at: null }), no('PT403'));
  const current = await trash();
  await assert.rejects(call(bob, 'board_purge', old), no('PT403'));
  await assert.rejects(call(null, 'board_purge', current), no('42501'));
  await call(bob, 'board_purge', current);
  assert.deepEqual((await call(bob, 'board_mine')).trash, []);
  for (const table of ['strokes', 'members', 'requests']) {
    assert.equal((await db.query(`select * from whiteboard.${table} where board = $1`, [board])).rows.length, 0);
  }
  const row = (await db.query('select settings, preview, code from whiteboard.boards where id = $1', [board])).rows[0];
  assert.deepEqual(row, { settings: {}, preview: null, code: null });
  await assert.rejects(call(bob, 'board_delete', { board, undo: true }), no('PT403'));
  for (const who of [bob, cat]) await assert.rejects(call(who, 'board_sync', { board, adds: ink }), no('PT403'));
});

test('a picture for the library must be a picture', async () => {
  const board = id('a');
  await assert.rejects(call(ann, 'board_set_preview', { board, src: 'https://evil.test/x.png' }), no('PT400'));
  assert.equal(await call(ann, 'board_set_preview', { board, src: 'data:image/png;base64,AAAA' }), 1);
  assert.equal((await call(ann, 'board_previews', { boards: [board] }))[0].src, 'data:image/png;base64,AAAA');
});
