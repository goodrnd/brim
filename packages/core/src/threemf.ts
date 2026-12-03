// Reads and writes 3MF, including Bambu Studio projects, where one object is several solids with a filament each.
import {strFromU8, strToU8, unzipSync, zipSync} from 'fflate';
import {bounds} from './model.ts';

/** One closed solid of an object. Bambu Studio calls this a part; here it is a body, since a Brim Part is the whole object. */
export interface Body {
  name: string;
  /** 1-based filament slot, Bambu's `extruder`. */
  extruder: number;
  positions: Float32Array;
}

export interface ThreeMfObject {
  id: string;
  name: string;
  bodies: Array<Body>;
}

const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
const unescape = (s: string) =>
  s.replaceAll(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({amp: '&', apos: "'", gt: '>', lt: '<', quot: '"'})[e]!);
const escape = (s: string) =>
  s.replaceAll(/[<>&"]/g, (c) => ({'"': '&quot;', '&': '&amp;', '<': '&lt;', '>': '&gt;'})[c]!);

/** Applies a 3MF transform (12 numbers, row vectors) to a copy of a soup; `move` false keeps only the rotation. */
function transform(p: Float32Array, text: string | undefined, move = true): Float32Array {
  const out = new Float32Array(p);
  const t = text?.trim().split(/\s+/).map(Number);
  if (!t) {
    return out;
  }
  if (t.length !== 12 || t.some(Number.isNaN)) {
    throw new Error(`bad 3MF transform "${text}"`);
  }
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      out[i + k] = p[i] * t[k] + p[i + 1] * t[3 + k] + p[i + 2] * t[6 + k] + (move ? t[9 + k] : 0);
    }
  }
  return out;
}

/**
 * Every object on the build plates, turned the way it lies on its plate but not moved there.
 * Names and filaments come from Bambu Studio's settings when the file has them.
 */
// shortcut: regexes over the XML slicers write, mm assumed, mirroring transforms not re-wound; use an XML parser if a file trips it.
export function read3mf(file: Uint8Array): Array<ThreeMfObject> {
  const zip = unzipSync(file);
  const root = '/3D/3dmodel.model';
  const text = (path: string) => {
    const f = zip[path.replace(/^\//, '')];
    if (!f) {
      throw new Error(`3MF has no ${path}`);
    }
    return strFromU8(f);
  };

  const models = new Map<string, Map<string, string>>();
  const object = (path: string, id: string) => {
    if (!models.has(path)) {
      const found = text(path).matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g);
      models.set(path, new Map([...found].map((m) => [attr(m[1], 'id')!, m[2]])));
    }
    const xml = models.get(path)!.get(id);
    if (xml === undefined) {
      throw new Error(`3MF has no object ${id} in ${path}`);
    }
    return xml;
  };

  const meshes = new Map<string, Float32Array>();
  const solids = (path: string, id: string): Array<{id: string; positions: Float32Array}> => {
    const xml = object(path, id);
    if (!xml.includes('<mesh')) {
      return [...xml.matchAll(/<component\b[^>]*>/g)].flatMap(([tag]) =>
        solids(attr(tag, 'path') ?? path, attr(tag, 'objectid')!).map((s) => ({
          id: s.id,
          positions: transform(s.positions, attr(tag, 'transform')),
        })),
      );
    }
    const key = `${path}#${id}`;
    if (!meshes.has(key)) {
      const v = [...xml.matchAll(/<vertex\b[^>]*>/g)].map(([tag]) => [attr(tag, 'x'), attr(tag, 'y'), attr(tag, 'z')]);
      const tris = [...xml.matchAll(/<triangle\b[^>]*>/g)];
      const positions = new Float32Array(tris.length * 9);
      tris.forEach(([tag], t) =>
        ['v1', 'v2', 'v3'].forEach((name, k) => positions.set(v[Number(attr(tag, name))].map(Number), t * 9 + k * 3)),
      );
      if (positions.some(Number.isNaN)) {
        throw new Error(`3MF object ${id} in ${path} has a broken mesh`);
      }
      meshes.set(key, positions);
    }
    return [{id, positions: meshes.get(key)!}];
  };

  // Bambu Studio keeps names and filaments apart from the geometry, keyed by object id and part id.
  const meta = new Map<string, {name?: string; extruder?: string}>();
  if (zip['Metadata/model_settings.config']) {
    const value = (xml: string, key: string) => {
      const v = new RegExp(`<metadata key="${key}" value="([^"]*)"`).exec(xml)?.[1];
      return v === undefined ? v : unescape(v);
    };
    for (const [, objectId, inner] of text('Metadata/model_settings.config').matchAll(
      /<object id="(\d+)">([\s\S]*?)<\/object>/g,
    )) {
      const own = inner.split('<part')[0];
      meta.set(objectId, {extruder: value(own, 'extruder'), name: value(own, 'name')});
      for (const [, partId, part] of inner.matchAll(/<part id="(\d+)"[^>]*>([\s\S]*?)<\/part>/g)) {
        meta.set(`${objectId}/${partId}`, {
          extruder: value(part, 'extruder') ?? value(own, 'extruder'),
          name: value(part, 'name'),
        });
      }
    }
  }

  return [...text(root).matchAll(/<item\b[^>]*>/g)].map(([tag]) => {
    const id = attr(tag, 'objectid')!;
    return {
      bodies: solids(root, id).map((s) => {
        const m = meta.get(`${id}/${s.id}`) ?? meta.get(id);
        return {
          extruder: Number(m?.extruder ?? 1),
          name: m?.name ?? `body ${s.id}`,
          positions: transform(s.positions, attr(tag, 'transform'), false),
        };
      }),
      id,
      name: meta.get(id)?.name ?? `object ${id}`,
    };
  });
}

// Bambu Studio treats a file from a version older than this as legacy and slows its travel moves when slicing.
const STUDIO = '02.05.03.61';
const head = `<?xml version="1.0" encoding="UTF-8"?>\n`;
const model = `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">`;

/**
 * Writes one object made of `bodies` as a Bambu Studio project, centred on a 256 mm plate and resting on it.
 * `extra` adds files as they are, such as another project's `Metadata/project_settings.config` to keep its
 * printer, filaments and print settings.
 */
export function write3mf(name: string, bodies: Array<Body>, extra: Record<string, Uint8Array> = {}): Uint8Array {
  const meshes = bodies.map((b, n) => {
    const index = new Map<string, number>();
    const vertices: Array<string> = [];
    const triangles: Array<string> = [];
    for (let t = 0; t < b.positions.length; t += 9) {
      const [v1, v2, v3] = [0, 3, 6].map((k) => {
        const [x, y, z] = b.positions.subarray(t + k, t + k + 3);
        const key = `x="${x}" y="${y}" z="${z}"`;
        if (!index.has(key)) {
          index.set(key, vertices.push(`<vertex ${key}/>`) - 1);
        }
        return index.get(key);
      });
      triangles.push(`<triangle v1="${v1}" v2="${v2}" v3="${v3}"/>`);
    }
    return `<object id="${n + 1}" type="model"><mesh><vertices>${vertices.join('')}</vertices><triangles>${triangles.join('')}</triangles></mesh></object>`;
  });
  const [min, max] = bounds(Float32Array.from(bodies.flatMap((b) => bounds(b.positions).flat())));
  const id = bodies.length + 1;
  const identity = '1 0 0 0 1 0 0 0 1';
  const files = {
    '3D/3dmodel.model': `${head}${model}<metadata name="Application">BambuStudio-${STUDIO}</metadata><metadata name="BambuStudio:3mfVersion">1</metadata><resources><object id="${id}" type="model"><components>${bodies
      .map(
        (_, n) => `<component p:path="/3D/Objects/object_1.model" objectid="${n + 1}" transform="${identity} 0 0 0"/>`,
      )
      .join(
        '',
      )}</components></object></resources><build><item objectid="${id}" transform="${identity} ${128 - (min[0] + max[0]) / 2} ${128 - (min[1] + max[1]) / 2} ${-min[2]}" printable="1"/></build></model>`,
    '3D/Objects/object_1.model': `${head}${model}<resources>${meshes.join('')}</resources><build/></model>`,
    '3D/_rels/3dmodel.model.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/Objects/object_1.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
    'Metadata/model_settings.config': `${head}<config><object id="${id}"><metadata key="name" value="${escape(name)}"/><metadata key="extruder" value="${bodies[0].extruder}"/>${bodies
      .map(
        (b, n) =>
          `<part id="${n + 1}" subtype="normal_part"><metadata key="name" value="${escape(b.name)}"/><metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/><metadata key="extruder" value="${b.extruder}"/></part>`,
      )
      .join('')}</object></config>`,
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
  };
  return zipSync({...extra, ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))});
}
