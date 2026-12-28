import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caught, extent, moved, pack, scaled, touched, unpack } from '../ink.js';

const src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const picture = { id: 'a', kind: 'image', z: 3, q: 16, box: [20, 10, 220, 110], asset: { src }, P: [] };

test('a picture keeps its pixels and placement through a save, move and resize', () => {
  const saved = pack(picture);
  assert.equal(saved[5], src); // counted against the live save budget
  const back = unpack('a', saved);
  assert.deepEqual(back, picture);
  const larger = scaled(moved(back, 5, -10, 'b'), 1.5, 25, 0, 'c');
  assert.deepEqual(extent(larger), [25, 0, 325, 150]);
  assert.equal(larger.asset, back.asset);
  assert.deepEqual(unpack('c', pack(larger)), larger);
  assert.deepEqual(extent(back), [20, 10, 220, 110]);
});

test('a tap or a loop around most of the picture selects it', () => {
  assert.equal(touched(picture, [40, 20], [40, 20], 1), true);
  assert.equal(touched(picture, [0, 0], [0, 0], 1), false);
  const loop = (end) => [[0, 0], [end, 0], [end, 200], [0, 200]];
  assert.deepEqual(caught([picture], loop(200)), [picture]);
  assert.deepEqual(caught([picture], loop(60)), []);
});

test('shared pictures reject links, non-raster data, oversized payloads and invalid bounds', () => {
  const saved = pack(picture);
  for (const value of ['https://example.org/image.png', 'data:image/svg+xml;base64,AAAA', src + 'A'.repeat(400000)]) {
    assert.equal(unpack('a', saved.with(5, value)), null);
  }
  for (const value of [NaN, '20', 220, 400]) assert.equal(unpack('a', saved.with(6, value)), null);
});
