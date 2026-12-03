import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import {printersApi} from '../src/api.ts';
import {type Env, type PrintRecord, type Progress, ToolError} from '../src/bambu.ts';

const serial = '20P00A000000001';
const token = '12345678';
const json = {'content-type': 'application/json'};

void test('printers api: discover, reject bad input and codes, connect, status without the code', async (t) => {
  const opened: Array<Partial<Env>> = [];
  let closed = 0;
  const sliced: Array<unknown> = [];
  const printed: Array<unknown> = [];
  let fail: ToolError['outcome'];
  const api = printersApi({
    find: async () => ({network: 'complete', printers: [{host: '192.168.1.5', serial, name: 'X2D', model: 'x2d'}]}),
    open: async (env) => {
      opened.push(env);
      const state: Progress['state'] = env.BAMBU_TOKEN === token ? 'idle' : 'offline';
      return {
        progress: async (): Promise<Progress> => ({state, problems: []}),
        filaments: async () => ({trays: [{slot: 0, tray_type: 'PLA', resolved_profile_path: '/pla.json'}]}),
        slice: async (path: string, args = {}) => (sliced.push(args), path.replace(/stl$/, 'gcode.3mf')),
        print: async (path: string, slots: Array<number>) => {
          printed.push([path.split('/').pop(), slots]);
          if (fail) {
            throw Object.assign(new ToolError('lost'), {outcome: fail});
          }
          return null;
        },
        record: async (): Promise<PrintRecord> => ({
          record: {id: 'r1', dispatchedAt: new Date(Date.now() + 1000).toISOString(), dispatch: {outcome: 'accepted'}},
        }),
        camera: async (since: number) => ({status: 'frame' as const, seq: since + 1, base64: 'AA=='}),
        close: async () => void closed++,
      };
    },
  });
  const server = createServer(api.middleware).listen(0);
  t.after(() => (server.close(), api.close()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: unknown) =>
    fetch(`${base}/${serial}`, {method: 'POST', headers: json, body: JSON.stringify(body)}).then(
      async (r) => [r.status, await r.text()] as const,
    );

  const found = await (await fetch(`${base}/discover`)).json();
  assert.equal(found.printers[0].serial, serial);
  assert.equal((await fetch(`${base}/${serial}`)).status, 404);
  assert.equal((await fetch(`${base}/not-a-serial`)).status, 404);

  const simple = await fetch(`${base}/${serial}`, {
    method: 'POST',
    body: JSON.stringify({host: '192.168.1.5', model: 'x2d', token}),
  });
  assert.equal(simple.status, 415);
  assert.equal((await post({host: 'printer.local', model: 'x2d', token}))[0], 400);
  assert.equal((await post({host: '8.8.8.8', model: 'x2d', token}))[0], 400);
  assert.equal((await post({host: '192.168.1.5', model: 'nope', token}))[0], 400);
  assert.equal((await post({host: '192.168.1.5', model: 'x2d', token: 'a b'}))[0], 400);
  assert.equal(opened.length, 0);

  assert.equal((await post({host: '192.168.1.5', model: 'x2d', token: '00000000'}))[0], 401);
  assert.equal(closed, 1);
  assert.equal((await fetch(`${base}/${serial}`)).status, 404);

  const [status, text] = await post({host: '192.168.1.5', model: 'x2d', token});
  assert.equal(status, 200);
  assert.ok(!text.includes(token));
  assert.deepEqual(opened.at(-1), {
    PRINTER_HOST: '192.168.1.5',
    BAMBU_SERIAL: serial,
    BAMBU_TOKEN: token,
    BAMBU_MODEL: 'x2d',
  });

  const live = await fetch(`${base}/${serial}`);
  const liveText = await live.text();
  assert.equal(live.status, 200);
  assert.equal(JSON.parse(liveText).progress.state, 'idle');
  assert.ok(!liveText.includes(token));

  assert.equal((await fetch(`${base}/20P00A000000009/camera`)).status, 404);
  const frame = await (await fetch(`${base}/${serial}/camera?since=4`)).json();
  assert.deepEqual(frame, {status: 'frame', seq: 5, base64: 'AA=='});
  assert.equal((await (await fetch(`${base}/${serial}/camera?since=-1`)).json()).seq, 1);

  const print = (query: string, type = 'model/stl', body = 'solid') =>
    fetch(`${base}/${query}`, {method: 'POST', headers: {'content-type': type}, body}).then(
      async (r) => [r.status, await r.json()] as const,
    );
  const ok = `${serial}/print?name=My%20cube&layer=0.2&infill=15&slot=0`;
  assert.equal((await print(`20P00A000000009/print?layer=0.2&infill=15&slot=0`))[0], 404);
  assert.equal((await print(`${serial}/print?layer=0.2&infill=15`))[0], 400);
  assert.equal((await print(`${serial}/print?layer=9&infill=15&slot=0`))[0], 400);
  assert.equal((await print(ok, 'text/plain'))[0], 415);
  assert.equal((await print(`${serial}/print?layer=0.2&infill=15&slot=3`))[0], 400, 'nothing loaded in tray 3');
  assert.equal(printed.length, 0);

  const [sent, {dispatch}] = await print(ok);
  assert.equal(sent, 200);
  assert.deepEqual([dispatch.recordId, dispatch.status], ['r1', 'accepted']);
  assert.deepEqual(sliced, [{layer_height: 0.2, sparse_infill_density: '15%', load_filaments: '/pla.json'}]);
  assert.deepEqual(printed, [['My_cube.gcode.3mf', [0]]]);

  // The MCP says nothing went out: no dispatch, so the person may send again.
  fail = 'not-sent';
  const refused = await print(ok);
  assert.deepEqual(refused, [502, {error: 'lost'}]);
  // It may have gone out: the Job records it and is not sent again.
  fail = 'unknown';
  const lost = await print(ok);
  assert.equal(lost[0], 502);
  assert.equal(lost[1].dispatch.status, 'unconfirmed');
});
