import assert from 'node:assert/strict';
import test from 'node:test';
import {toManifold} from '../src/csg.ts';
import {buildGridfinity, clampGridfinity, type Gridfinity} from '../src/gridfinity.ts';
import {size, volume} from '../src/model.ts';

const bin: Gridfinity = {kind: 'bin', width: 2, depth: 1, height: 3, compartments: 1};

/** Welding throws unless the soup is one closed solid; genus counts its through-holes. */
const genus = (p: Float32Array) => {
  const m = toManifold(p);
  try {
    assert.equal(m.decompose().length, 1);
    return m.genus();
  } finally {
    m.delete();
  }
};
const mm = (p: Float32Array) => size(p).map((v) => Math.round(v * 100) / 100);

void test('a bin is one closed solid of the spec size', async () => {
  const p = await buildGridfinity(bin);
  assert.deepEqual(mm(p), [83.5, 41.5, 3 * 7 + 3.8]);
  assert.equal(genus(p), 0);
  // Mostly air: thin walls around a cavity.
  assert.ok(volume(p) > 0 && volume(p) < 0.35 * 83.5 * 41.5 * 24.8, `volume ${volume(p)}`);
});

void test('dividers add material and keep the bin closed', async () => {
  const p = await buildGridfinity({...bin, compartments: 4});
  assert.equal(genus(p), 0);
  assert.deepEqual(mm(p), [83.5, 41.5, 24.8]);
  const each = (volume(p) - volume(await buildGridfinity(bin))) / 3;
  assert.ok(each > 400 && each < 1.2 * 41.5 * 15, `divider volume ${each}`);
});

void test('a baseplate is a frame with one opening per cell', async () => {
  const p = await buildGridfinity({...bin, kind: 'baseplate', width: 3, depth: 2});
  assert.deepEqual(mm(p), [126, 84, 4.8]);
  assert.equal(genus(p), 6);
});

void test('sizes are clamped to whole units in range', () => {
  assert.deepEqual(clampGridfinity({kind: 'bin', width: 0, depth: 2.4, height: 99, compartments: 9}), {
    kind: 'bin',
    width: 1,
    depth: 2,
    height: 12,
    compartments: 3,
  });
  assert.equal(clampGridfinity({...bin, width: Number.NaN}).width, 1);
});
