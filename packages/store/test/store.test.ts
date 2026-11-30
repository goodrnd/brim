import assert from 'node:assert/strict';
import {mkdtemp, readdir, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {storeApi} from '../src/api.ts';
import {bucket} from '../src/bucket.ts';
import {openDb} from '../src/db.ts';

async function serve(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'brim-store-'));
  const db = await openDb(join(dir, 'brim.db'));
  const files = bucket(join(dir, 'files'));
  const api = storeApi(db, files);
  const server = createServer((req, res) => api(req, res, () => ((res.statusCode = 418), res.end()))).listen(0);
  t.after(async () => (server.close(), await db.destroy(), await rm(dir, {recursive: true})));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  /** Saves items to a collection, as the web app does. */
  const put = (path: string, put: unknown, remove: Array<unknown> = []) =>
    fetch(`${base}/${path}`, {
      method: 'PATCH',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({put, remove}),
    });
  return {dir, db, files, base, put};
}

void test('files: upload, dedupe, list, download, delete', async (t) => {
  const {dir, files, base} = await serve(t);
  const upload = (name: string, body: string) =>
    fetch(`${base}/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: {'content-type': 'model/stl'},
      body,
    });

  const a = await (await upload('cube.stl', 'solid cube')).json();
  const b = await (await upload('copy.stl', 'solid cube')).json();
  assert.equal(a.sha256, b.sha256);
  assert.equal(a.size, 10);
  assert.equal((await readdir(join(dir, 'files', a.sha256.slice(0, 2)))).length, 1);
  assert.equal((await upload('../evil', 'x')).status, 400);
  const form = await fetch(`${base}/files?name=x`, {
    method: 'POST',
    headers: {'content-type': 'text/plain'},
    body: 'x',
  });
  assert.equal(form.status, 415);

  const list = await (await fetch(`${base}/files`)).json();
  assert.deepEqual(list.map((f: {name: string}) => f.name).sort(), ['copy.stl', 'cube.stl']);

  const got = await fetch(`${base}/files/${a.id}`);
  assert.equal(got.headers.get('content-type'), 'model/stl');
  assert.match(got.headers.get('content-disposition')!, /attachment/);
  assert.equal(await got.text(), 'solid cube');

  // Bytes stay while another File shares them, and go with the last one.
  await fetch(`${base}/files/${a.id}`, {method: 'DELETE'});
  assert.equal(await files.has(a.sha256), true);
  await fetch(`${base}/files/${b.id}`, {method: 'DELETE'});
  assert.equal(await files.has(a.sha256), false);
  assert.equal((await fetch(`${base}/files/${a.id}`)).status, 404);
  assert.equal((await fetch(`${base.replace('/api', '')}/other`)).status, 418, 'other paths fall through');
});

void test('state: collections round-trip, mesh entries by hash, bad input keeps the old value', async (t) => {
  const {base, put} = await serve(t);
  const blob = await (
    await fetch(`${base}/blobs`, {method: 'PUT', body: new Uint8Array(new Float32Array([1, 2, 3]).buffer)})
  ).json();
  const parts = [
    {
      id: 'p2',
      name: 'Box',
      edited: 2,
      history: [{prompt: 'box', changes: ['box'], model: {type: 'param', spec: {kind: 'box', width: 10}}}],
    },
    {id: 'p1', history: [{prompt: 'Imported a.stl', changes: [], model: {type: 'mesh', name: 'a', ...blob}}]},
  ];
  assert.equal((await put('state/parts', parts)).status, 200);
  assert.equal(
    (
      await put('state/jobs', [
        {
          id: 'j',
          partId: 'p1',
          part: 'a',
          printer: 'MK4',
          material: 'PLA',
          layer: 0.2,
          infill: 15,
          seconds: 60,
          grams: 1.5,
          at: 1,
          dispatch: {at: 2, recordId: 'r', status: 'accepted'},
        },
      ])
    ).status,
    200,
  );
  assert.equal((await put('state/printers', {mk4: {name: 'MK4', bed: [250, 210, 220]}})).status, 200);
  assert.equal((await put('state/slice', {printer: 'mk4', layer: 0.2})).status, 200);

  assert.equal((await put('state/parts', [{id: 'x'}])).status, 400);
  assert.equal((await put('state/nope', [])).status, 404);

  const state = await (await fetch(`${base}/state`)).json();
  assert.deepEqual(state.parts, parts, 'newest first, same shape; unset fields stay unset');
  assert.equal(state.jobs[0].grams, 1.5);
  assert.equal('outcome' in state.jobs[0], false);
  assert.deepEqual(state.jobs[0].dispatch, {at: 2, recordId: 'r', status: 'accepted'});
  assert.deepEqual(state.printers, {mk4: {name: 'MK4', bed: [250, 210, 220]}});
  assert.equal(state.materials, undefined, 'never saved: the client uses its presets');
  assert.deepEqual(state.slice, {printer: 'mk4', layer: 0.2});

  const bytes = new Float32Array(await (await fetch(`${base}/blobs/${blob.sha256}`)).arrayBuffer());
  assert.deepEqual([...bytes], [1, 2, 3]);
  assert.equal((await fetch(`${base}/blobs/${'0'.repeat(64)}`)).status, 404);
});

const note = (id: string, body: string) => ({id, projectId: 'p', body, edited: 1});
const part = (id: string, name: string, edited: number) => ({
  id,
  name,
  edited,
  history: [{prompt: name, changes: [], model: {type: 'param', spec: {kind: 'box'}}}],
});

void test('state: a save touches only the items it names', async (t) => {
  const {base, put} = await serve(t);
  const read = async () => (await fetch(`${base}/state`)).json();
  await put('state/notes', [note('a', 'one'), note('b', 'two'), note('c', 'three')]);
  await put('state/parts', [part('x', 'Box', 1), part('y', 'Tray', 2)]);
  await put('state/uses', [
    {projectId: 'p', itemId: 'x', qty: 1},
    {projectId: 'p', itemId: 'y', qty: 1},
  ]);
  await put('state/printers', {mk4: {name: 'MK4'}, x2d: {name: 'X2D'}});

  // Two clients that both loaded the state above, each saving its own edit.
  await put('state/notes', [note('a', 'ONE')]);
  await put('state/notes', [note('d', 'four')], ['b']);
  await put('state/parts', [part('x', 'Box v2', 3)]);
  await put('state/parts', [], ['y']);
  await put('state/uses', [{projectId: 'p', itemId: 'x', qty: 2}], [{projectId: 'p', itemId: 'y'}]);
  await put('state/printers', {mk4: {name: 'MK4S'}}, ['x2d']);

  const state = await read();
  assert.deepEqual(
    state.notes.map((n: {body: string}) => n.body),
    ['ONE', 'three', 'four'],
    'both edits kept, in the order the notes were added',
  );
  assert.deepEqual(state.parts, [part('x', 'Box v2', 3)]);
  assert.deepEqual(state.uses, [{projectId: 'p', itemId: 'x', qty: 2}]);
  assert.deepEqual(state.printers, {mk4: {name: 'MK4S'}});

  assert.equal((await put('state/notes', [note('e', 'five'), {body: 'no id'}])).status, 400);
  assert.equal((await put('state/uses', [], ['x'])).status, 400, 'a use is named by project and item');
  assert.equal(
    (await fetch(`${base}/state/notes`, {method: 'PATCH', headers: {'content-type': 'application/json'}, body: '[]'}))
      .status,
    400,
  );
  assert.equal((await put('state/slice', undefined)).status, 400, 'a save without put');
  assert.equal((await read()).notes.length, 3, 'a refused save changes nothing');
});

void test('bucket: rejects uploads over the cap and leaves no temp file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'brim-bucket-'));
  t.after(() => rm(dir, {recursive: true}));
  const files = bucket(dir);
  await assert.rejects(files.put([Buffer.from('12345')], 4), /too large/);
  assert.deepEqual(await readdir(dir), []);
  assert.throws(() => files.path('../../etc/passwd'), /bad sha256/);
});
