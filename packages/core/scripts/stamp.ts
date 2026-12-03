// Lists the objects in a 3MF, or stamps an image on one of them and writes it as a new Bambu Studio project.
// Usage: node packages/core/scripts/stamp.ts in.3mf
//        node packages/core/scripts/stamp.ts in.3mf --object 11 --image logo.png --out out.3mf
//          [--width 60] [--at 0,0] [--mode inlay|engrave|emboss] [--face top|bottom] [--depth 0.6] [--extruder 2] [--invert] [--preview out.png]
// Repeat --image, --width and --at together to stamp several things at once; --image text:X2D stamps text.
/* oxlint-disable no-console -- CLI script: printing results is its job */
import {readFileSync, writeFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {unzipSync} from 'fflate';
import sharp from 'sharp';
import {bounds, size, volume} from '../src/model.ts';
import {inkSolid, stamp} from '../src/stamp.ts';
import {read3mf, write3mf} from '../src/threemf.ts';

const {positionals, values: o} = parseArgs({
  allowPositionals: true,
  options: {
    at: {multiple: true, type: 'string'},
    depth: {default: '0.6', type: 'string'},
    extruder: {default: '2', type: 'string'},
    face: {default: 'bottom', type: 'string'},
    image: {multiple: true, type: 'string'},
    invert: {default: false, type: 'boolean'},
    mode: {default: 'inlay', type: 'string'},
    object: {type: 'string'},
    out: {type: 'string'},
    preview: {type: 'string'},
    width: {multiple: true, type: 'string'},
  },
});
const source = readFileSync(positionals[0]);
const objects = read3mf(source);
// Pango reads the text as markup.
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const mm = (p: Float32Array) =>
  size(p)
    .map((n) => n.toFixed(1))
    .join(' x ');

if (!o.image) {
  for (const obj of objects) {
    console.log(`${obj.id}\t${obj.name}`);
    for (const b of obj.bodies) {
      console.log(`\t${b.name}\tfilament ${b.extruder}\t${mm(b.positions)} mm`);
    }
  }
  process.exit();
}

const object = objects.find((x) => x.id === o.object);
const {face, mode} = o;
const depth = Number(o.depth);
if (!object || object.bodies.length !== 1) {
  throw new Error(`--object must be the id of an object with one body; run without --image to list them`);
}
if (!o.out || (mode !== 'inlay' && mode !== 'engrave' && mode !== 'emboss') || (face !== 'top' && face !== 'bottom')) {
  throw new Error('need --out, --mode inlay|engrave|emboss and --face top|bottom');
}
if (!(depth > 0)) {
  throw new Error('--depth is mm above 0');
}
const extruder = Number(o.extruder);
if (!Number.isInteger(extruder) || extruder < 1) {
  throw new Error('--extruder is a filament slot from 1');
}
// Options pair up with images by order, so a missing one would silently land on the wrong image.
for (const list of [o.width, o.at]) {
  if (list && list.length !== o.image.length) {
    throw new Error('with several --image, give --width and --at once per image, in the same order');
  }
}

// A cut stands 1 mm proud so the face is cut cleanly; an emboss sinks 0.2 mm so it fuses with the body.
const sink = mode === 'emboss' ? 0.2 : depth;
const art = await Promise.all(
  o.image.map(async (image, n) => {
    const width = Number(o.width?.[n] ?? 60);
    const [x, y, ...rest] = (o.at?.[n] ?? '0,0').split(',').map(Number);
    if (!(width > 0) || !Number.isFinite(x) || !Number.isFinite(y) || rest.length) {
      throw new Error(`${image}: --width is mm above 0 and --at is x,y in mm`);
    }
    // Ink is whatever is dark once the image lies on white, so black on transparent and black on white both work.
    // shortcut: text uses the system's bold sans; add a --font option when a label needs a particular typeface.
    const {data, info} = await (
      image.startsWith('text:')
        ? sharp({text: {dpi: 600, font: 'sans bold', rgba: true, text: escape(image.slice(5))}})
        : sharp(image)
    )
      .flatten({background: '#fff'})
      .greyscale()
      .negate({alpha: false})
      .raw()
      .toBuffer({resolveWithObject: true});
    const ink = {data: o.invert ? data.map((v) => 255 - v) : data, height: info.height, width: info.width};
    return {at: [x, y] as [number, number], solid: inkSolid(ink, width, mode === 'emboss' ? depth + sink : depth + 1)};
  }),
);
const [body] = object.bodies;
const made = stamp(body.positions, art, {face, mode, sink});
const bodies = [{...body, positions: made.body}];
if (made.inlay) {
  const name = o.image.map((image) => image.split('/').pop()).join(' + ');
  bodies.push({extruder, name, positions: made.inlay});
}
// Carry the source project's printer, filaments and print settings along when it has them.
const settings = unzipSync(source, {filter: (f) => f.name === 'Metadata/project_settings.config'});
writeFileSync(o.out, write3mf(object.name, bodies, settings));
for (const b of bodies) {
  console.log(
    `${b.name}\tfilament ${b.extruder}\t${mm(b.positions)} mm\t${(volume(b.positions) / 1000).toFixed(2)} cm3`,
  );
}
console.log(`wrote ${o.out}`);

if (o.preview) {
  // The stamped face seen from outside the part, so a mirrored or misplaced image shows before anything is printed.
  const [lo, hi] = bounds(made.body);
  const z = face === 'top' ? hi[2] : lo[2];
  const flip = face === 'top' ? -1 : 1; // from above y points up the picture, from below it points down
  const faceOf = (p: Float32Array, fill: string) => {
    let svg = '';
    for (let i = 0; i < p.length; i += 9) {
      if ([2, 5, 8].every((k) => Math.abs(p[i + k] - z) < 0.01)) {
        svg += `<polygon fill="${fill}" points="${[0, 3, 6].map((k) => `${p[i + k]},${flip * p[i + k + 1]}`).join(' ')}"/>`;
      }
    }
    return svg;
  };
  const [w, h] = [hi[0] - lo[0], hi[1] - lo[1]];
  const y = flip === 1 ? lo[1] : -hi[1];
  await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges" viewBox="${lo[0]} ${y} ${w} ${h}" width="${Math.round(w * 4)}"><rect x="${lo[0]}" y="${y}" width="${w}" height="${h}" fill="#fff"/>${faceOf(made.body, '#333')}${made.inlay ? faceOf(made.inlay, '#e8a33d') : ''}</svg>`,
    ),
  )
    .png()
    .toFile(o.preview);
  console.log(`wrote ${o.preview}`);
}
