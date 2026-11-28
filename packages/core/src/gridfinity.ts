// Gridfinity bins and baseplates (https://gridfinity.xyz/specification/), built with manifold-3d.
// Profiles follow gridfinity-rebuilt-openscad's standard.scad and gridfinity-baseplate.scad.
import type {Manifold} from 'manifold-3d';
import {finalize} from './model.ts';

export interface Gridfinity {
  kind: 'bin' | 'baseplate';
  width: number; // grid units of 42 mm
  depth: number;
  height: number; // bins only: units of 7 mm, not counting the stacking lip
  compartments: number; // bins only: split across the width
}

export const PITCH = 42;
export const UNIT = 7;
const WALL = 1.2; // three 0.4 mm lines
const FLOOR = 7; // top of a bin's floor: the 4.75 mm foot plus the bridge over it
const LIP = 3.8; // the spec's 4.4 mm lip ends in a knife edge; stopping here leaves a 0.6 mm rim

export const limits = {width: [1, 8], depth: [1, 8], height: [2, 12]} as const;

const clamp = (v: number, [min, max]: readonly [number, number]) => Math.min(Math.max(Math.round(v) || min, min), max);

/** Whole units inside `limits`, and compartments no narrower than a third of a grid unit. */
export const clampGridfinity = (g: Gridfinity): Gridfinity => {
  const width = clamp(g.width, limits.width);
  return {
    kind: g.kind,
    width,
    depth: clamp(g.depth, limits.depth),
    height: clamp(g.height, limits.height),
    compartments: clamp(g.compartments, [1, width * 3]),
  };
};

export const describeGridfinity = (g: Gridfinity) =>
  g.kind === 'bin'
    ? `Gridfinity bin ${g.width} × ${g.depth} × ${g.height}${g.compartments > 1 ? `, ${g.compartments} compartments` : ''}`
    : `Gridfinity baseplate ${g.width} × ${g.depth}`;

type Layer = [radius: number, z: number];

/** Builds a triangle soup (Z up, centred, resting on z=0). */
export async function buildGridfinity(spec: Gridfinity): Promise<Float32Array> {
  // Loaded on first use: the manifold WASM is large.
  const {toSoup, wasm} = await import('./csg.ts');
  const g = clampGridfinity(spec);
  // Manifold objects live in WASM memory and are not garbage-collected.
  const made: Array<Manifold> = [];
  const keep = (m: Manifold) => (made.push(m), m);
  const union = (ms: Array<Manifold>) => keep(wasm.Manifold.union(ms));

  /** A rounded rectangle with corner centres at ±x, ±y whose corner radius changes with height. */
  const tower = (x: number, y: number, layers: Array<Layer>) =>
    union(
      layers.slice(1).map(([r1, z1], i) => {
        const [r0, z0] = layers[i];
        const cone = keep(wasm.Manifold.cylinder(z1 - z0, r0, r1, 32));
        const corners = [x, -x].flatMap((cx) => [y, -y].map((cy) => keep(cone.translate([cx, cy, z0]))));
        return keep(wasm.Manifold.hull(corners));
      }),
    );
  /** One copy of `m` per grid cell. */
  const cells = (m: Manifold) =>
    union(
      Array.from({length: g.width * g.depth}, (_, i) =>
        keep(
          m.translate([
            ((i % g.width) - (g.width - 1) / 2) * PITCH,
            (Math.floor(i / g.width) - (g.depth - 1) / 2) * PITCH,
            0,
          ]),
        ),
      ),
    );

  try {
    if (g.kind === 'baseplate') {
      // An open frame. The spec's 5 mm top is a knife edge; 4.8 leaves a 0.4 mm ridge between cells.
      const plate = tower(g.width * 21 - 4, g.depth * 21 - 4, [
        [4, 0],
        [4, 4.8],
      ]);
      const pocket = tower(17, 17, [
        [1.15, -1],
        [1.15, 0.35],
        [1.85, 1.05],
        [1.85, 2.85],
        [3.9, 4.9],
      ]);
      return finalize(toSoup(keep(plate.subtract(cells(pocket)))));
    }

    // A bin is 0.5 mm smaller than its cells, with 3.75 mm corners.
    const [x, y] = [(g.width * PITCH - 0.5) / 2 - 3.75, (g.depth * PITCH - 0.5) / 2 - 3.75];
    const top = g.height * UNIT;
    const foot = tower(17, 17, [
      [0.8, 0],
      [1.6, 0.8],
      [1.6, 2.6],
      [3.75, 4.75],
    ]);
    const body = tower(x, y, [
      [3.75, 4.75],
      [3.75, top + LIP],
    ]);
    // The inside: straight walls, a 45° support under the lip, then the lip, which is a baseplate pocket.
    const cavity = tower(x, y, [
      [3.75 - WALL, FLOOR],
      [3.75 - WALL, top - 1.2 - (2.6 - WALL)],
      [1.15, top - 1.2],
      [1.15, top],
      [1.85, top + 0.7],
      [1.85, top + 2.5],
      [4.25, top + 4.9],
    ]);
    const [innerX, innerY] = [2 * (x + 3.75 - WALL), 2 * (y + 3.75 - WALL)];
    // Dividers start 1 mm inside the floor and end inside the walls, so the union fuses them.
    // They stop 1 mm below the lip: a stacked bin's feet reach 0.35 mm under it.
    const dividers = Array.from({length: g.compartments - 1}, (_, i) =>
      keep(
        keep(wasm.Manifold.cube([WALL, innerY + WALL, top - FLOOR], true)).translate([
          -innerX / 2 + ((i + 1) * innerX) / g.compartments,
          0,
          (top + FLOOR) / 2 - 1,
        ]),
      ),
    );
    return finalize(toSoup(union([keep(union([cells(foot), body]).subtract(cavity)), ...dividers])));
  } finally {
    made.forEach((m) => m.delete());
  }
}
