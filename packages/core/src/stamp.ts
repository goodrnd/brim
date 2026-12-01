// Turns an image into a solid and stamps it on a flat face of a mesh: inlaid, engraved or raised.
import {boolean, toSoup, wasm} from './csg.ts';
import {bounds} from './model.ts';

/** One byte per pixel, top row first: 0 is blank, 255 is ink. */
export interface Ink {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Extrudes the inked area into a closed solid `width` mm wide, centred on the origin, from z 0 to `thickness`. */
export function inkSolid(ink: Ink, width: number, thickness: number, threshold = 127.5): Float32Array {
  const {data, height: h, width: w} = ink;
  // Grid point (i, j) with y up, inside a blank border so ink at the image edge still closes.
  const level = (i: number, j: number) =>
    (i < 1 || j < 1 || i > w || j > h ? 0 : data[(h - j) * w + i - 1]) - threshold;
  // Marching squares, one polygon per cell; the union below joins them, so no contour stitching is needed.
  const cells: Array<Array<[number, number]>> = [];
  for (let j = 0; j <= h; j++) {
    for (let i = 0; i <= w; i++) {
      const corners = [
        [i, j],
        [i + 1, j],
        [i + 1, j + 1],
        [i, j + 1],
      ];
      const v = corners.map(([x, y]) => level(x, y));
      if (v.every((x) => x < 0)) {
        continue;
      }
      const cell: Array<[number, number]> = [];
      for (let k = 0; k < 4; k++) {
        const n = (k + 1) % 4;
        if (v[k] >= 0) {
          cell.push([corners[k][0], corners[k][1]]);
        }
        if (v[k] >= 0 !== v[n] >= 0) {
          const t = v[k] / (v[k] - v[n]);
          cell.push([
            corners[k][0] + t * (corners[n][0] - corners[k][0]),
            corners[k][1] + t * (corners[n][1] - corners[k][1]),
          ]);
        }
      }
      cells.push(cell);
    }
  }
  if (!cells.length) {
    throw new Error('image has no ink');
  }
  const raw = new wasm.CrossSection(cells, 'Positive');
  const {max, min} = raw.bounds();
  const centred = raw.translate(-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2);
  const scaled = centred.scale(width / (max[0] - min[0]));
  const flat = scaled.simplify(0.01);
  const solid = flat.extrude(thickness);
  try {
    return toSoup(solid);
  } finally {
    for (const x of [raw, centred, scaled, flat, solid]) {
      x.delete();
    }
  }
}

export interface Stamped {
  body: Float32Array;
  /** Only for `inlay`: the solid that fills the cut. */
  inlay?: Float32Array;
}

export interface Art {
  /** A solid from `inkSolid`. */
  solid: Float32Array;
  /** Offset of its centre from the face's centre in mm, as you look at the face: x to the right, y up. */
  at?: [number, number];
}

export interface StampOptions {
  mode: 'inlay' | 'engrave' | 'emboss';
  /** Which flat face of the body's bounding box takes the art. On `bottom` the art reads correctly from below. */
  face: 'top' | 'bottom';
  /** How far the art goes into the face, mm. The rest of its thickness stands proud. */
  sink: number;
}

/**
 * Stamps art on a body. `engrave` cuts it out, `emboss` joins it on, and `inlay` cuts it out and returns the
 * cut-away volume as a second solid that sits flush, for printing in another filament.
 */
// shortcut: the face is the bounding box's flat top or bottom; a curved, tilted or recessed face needs a real projection.
// shortcut: pieces of art must not overlap each other; union them first if a layout ever needs that.
export function stamp(body: Float32Array, art: Array<Art>, {face, mode, sink}: StampOptions): Stamped {
  const [min, max] = bounds(body);
  const up = face === 'top';
  const tool = new Float32Array(art.reduce((n, a) => n + a.solid.length, 0));
  let o = 0;
  for (const {at = [0, 0], solid} of art) {
    for (let i = 0; i < solid.length; i += 3, o += 3) {
      // For the bottom face the art is turned half a turn about X, which keeps it a solid and readable from below.
      tool[o] = solid[i] + at[0] + (min[0] + max[0]) / 2;
      tool[o + 1] = (up ? 1 : -1) * (solid[i + 1] + at[1]) + (min[1] + max[1]) / 2;
      tool[o + 2] = up ? max[2] - sink + solid[i + 2] : min[2] + sink - solid[i + 2];
    }
  }
  if (mode === 'emboss') {
    return {body: boolean(body, tool, 'add')};
  }
  const cut = boolean(body, tool, 'subtract');
  return mode === 'inlay' ? {body: cut, inlay: boolean(body, tool, 'intersect')} : {body: cut};
}
