import assert from 'node:assert/strict';
import test from 'node:test';
import {unzipSync, zipSync} from 'fflate';
import {toManifold} from '../src/csg.ts';
import {bounds, buildPositions, newSpec, volume} from '../src/model.ts';
import {inkSolid, stamp} from '../src/stamp.ts';
import {read3mf, write3mf} from '../src/threemf.ts';

const closed = (p: Float32Array) => {
  const m = toManifold(p);
  m.delete();
  return true;
};
const near = (a: number, b: number, tolerance = 0.02) => Math.abs(a / b - 1) < tolerance;

// A ring with a dot above its centre: it has a hole, and it is not symmetric top to bottom.
const [n, mid] = [200, 99.5];
const data = new Uint8Array(n * n);
for (let row = 0; row < n; row++) {
  for (let col = 0; col < n; col++) {
    const r = Math.hypot(col - mid, row - mid);
    data[row * n + col] = (r > 60 && r < 90) || Math.hypot(col - mid, row - 60) < 12 ? 255 : 0;
  }
}
const art = inkSolid({data, height: n, width: n}, 30, 2);
const box = buildPositions(newSpec('box', {corner: 0, depth: 40, height: 10, wall: 0, width: 60}));
const dot = (p: Float32Array) => {
  // The dot is the only ink within 2 mm of the centre line that is not on the ring.
  const ys = [];
  for (let i = 0; i < p.length; i += 3) {
    if (Math.abs(p[i]) < 2 && Math.abs(p[i + 1]) < 10) {
      ys.push(p[i + 1]);
    }
  }
  return ys.reduce((a, b) => a + b, 0) / ys.length;
};

void test('an image becomes a closed solid of the asked width, with its hole and its top kept', () => {
  assert.ok(closed(art));
  const [min, max] = bounds(art);
  assert.ok(near(max[0] - min[0], 30, 0.001) && max[2] === 2 && min[2] === 0, String([min, max]));
  const scale = (30 / 180) ** 2; // the ring is 180 px across
  assert.ok(near(volume(art), Math.PI * (90 ** 2 - 60 ** 2 + 12 ** 2) * scale * 2), String(volume(art)));
  assert.ok(dot(art) > 0, 'the dot is above the centre, as in the image');
});

void test('an inlay fills exactly what it cuts from the body and sits flush with the face', () => {
  const made = stamp(box, [{solid: art}], {face: 'bottom', mode: 'inlay', sink: 0.6});
  assert.ok(made.inlay && closed(made.body) && closed(made.inlay));
  assert.ok(near(volume(made.body) + volume(made.inlay), volume(box), 1e-4));
  assert.ok(near(volume(made.inlay), (volume(art) / 2) * 0.6));
  assert.deepEqual(
    bounds(made.inlay).map((p) => +p[2].toFixed(3)),
    [0, 0.6],
  );
  assert.deepEqual(bounds(made.body), bounds(box));
  // Seen from below, up the picture is -y, so the dot must sit at -y to read the right way round.
  assert.ok(dot(made.inlay) < 0);
});

void test('engrave removes material and emboss adds it', () => {
  const engraved = stamp(box, [{solid: art}], {face: 'top', mode: 'engrave', sink: 0.6});
  const embossed = stamp(box, [{at: [10, 5], solid: art}], {face: 'top', mode: 'emboss', sink: 0.2});
  assert.ok(closed(engraved.body) && closed(embossed.body) && !engraved.inlay && !embossed.inlay);
  assert.ok(near(volume(box) - volume(engraved.body), (volume(art) / 2) * 0.6));
  assert.ok(near(volume(embossed.body) - volume(box), (volume(art) / 2) * 1.8));
  assert.ok(near(bounds(embossed.body)[1][2], 11.8, 1e-4));
});

void test('several pieces go on in one stamp, each placed as seen looking at the face', () => {
  const small = inkSolid({data, height: n, width: n}, 6, 2);
  const corner = (face: 'top' | 'bottom') =>
    stamp(box, [{solid: small}, {at: [20, 10], solid: small}], {face, mode: 'inlay', sink: 0.6}).inlay!;
  for (const face of ['top', 'bottom'] as const) {
    const inlay = corner(face);
    assert.ok(closed(inlay));
    assert.ok(near(volume(inlay), (volume(small) / 2) * 0.6 * 2));
    const [min, max] = bounds(inlay);
    // Right is +x on both faces; up is +y from above and -y from below.
    assert.ok(near(max[0], 23, 1e-3) && near(min[0], -3, 1e-3), String([min, max]));
    assert.ok(near(face === 'top' ? max[1] : -min[1], 13, 1e-3), String([min, max]));
  }
});

void test('a 3MF keeps each body, its name and its filament, and rests on the plate', () => {
  const made = stamp(box, [{solid: art}], {face: 'bottom', mode: 'inlay', sink: 0.6});
  const file = write3mf('lid & "logo"', [
    {extruder: 3, name: 'lid.stl', positions: made.body},
    {extruder: 2, name: 'logo <1>', positions: made.inlay!},
  ]);
  const [object, ...rest] = read3mf(file);
  assert.equal(rest.length, 0);
  assert.equal(object.name, 'lid & "logo"');
  assert.deepEqual(
    object.bodies.map((b) => [b.name, b.extruder]),
    [
      ['lid.stl', 3],
      ['logo <1>', 2],
    ],
  );
  assert.ok(near(volume(object.bodies[0].positions), volume(made.body), 1e-4));
  assert.ok(near(volume(object.bodies[1].positions), volume(made.inlay!), 1e-4));
  assert.ok(closed(object.bodies[0].positions));
});

void test('a 3MF without the parts it points at is refused', () => {
  const zip = unzipSync(write3mf('x', [{extruder: 1, name: 'x', positions: box}]));
  delete zip['3D/Objects/object_1.model'];
  assert.throws(() => read3mf(zipSync(zip)), /3MF has no \/3D\/Objects\/object_1\.model/);
});
