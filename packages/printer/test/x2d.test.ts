import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {defaults, mcpEnv, start} from '@brim/simulator/server.ts';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {printersApi} from '../src/api.ts';
import {connect, type Progress} from '../src/bambu.ts';

// The Dagger `sim` check sets BAMBU_STUDIO_PATH to its Linux Bambu Studio.
const studio = process.env.BAMBU_STUDIO_PATH || '/Applications/BambuStudio.app/Contents/MacOS/BambuStudio';

const v = (x: number, y: number, z: number) => [x * 20, y * 20, z * 20].join(' ');
/** A 20 mm cube as ASCII STL. */
function cube(path: string) {
  const quads = [
    [
      [0, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
      [1, 0, 0],
    ],
    [
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
    [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
      [0, 0, 1],
    ],
    [
      [0, 1, 0],
      [0, 1, 1],
      [1, 1, 1],
      [1, 1, 0],
    ],
    [
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 1],
      [0, 1, 0],
    ],
    [
      [1, 0, 0],
      [1, 1, 0],
      [1, 1, 1],
      [1, 0, 1],
    ],
  ];
  const facets = quads.flatMap(([a, b, c, d]) =>
    [
      [a, b, c],
      [a, c, d],
    ].map(
      (t) =>
        `facet normal 0 0 0\nouter loop\n${t.map((p) => `vertex ${v(p[0], p[1], p[2])}`).join('\n')}\nendloop\nendfacet`,
    ),
  );
  writeFileSync(path, `solid cube\n${facets.join('\n')}\nendsolid cube\n`);
}

const until = async (read: () => Promise<Progress>, ok: (p: Progress) => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
    const p = await read();
    if (ok(p)) {
      return p;
    }
  }
  throw new Error('timed out');
};

// The X2D prints through Bambu's closed networking plug-in; the simulator's stand-in helper takes its place.
void test(
  'slice an STL and print it on a simulated X2D through bambu-printer-mcp',
  // A set BAMBU_STUDIO_PATH must exist, so the Dagger check cannot pass by skipping.
  {skip: !process.env.BAMBU_STUDIO_PATH && !existsSync(studio) && 'needs Bambu Studio'},
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'brim-x2d-'));
    // The MCP always uses the printer's real ports, so this needs them free (stop `npm run simulator` first).
    const sim = await start({...defaults, dir, jobSeconds: 4, ssdp: false});
    t.after(() => sim.stop());
    // The MCP asks a person only for physical checks (after a cleared error, say); none come up here.
    const printer = await connect({...mcpEnv(sim.config), BAMBU_STUDIO_PATH: studio}, async () => false);
    t.after(() => printer.close());

    const idle = await printer.progress();
    assert.equal(idle.state, 'idle');
    const filaments = await printer.filaments();
    assert.ok(JSON.stringify(filaments).includes('PLA'));

    const stl = join(dir, 'cube.stl');
    cube(stl);
    const sliced = await printer.slice(stl);
    assert.match(sliced, /\.3mf$/);
    await printer.print(sliced, [0]);
    // Skip the ~30 s heat-up.
    sim.printer.nozzle = 220;
    sim.printer.bed = 55;
    await until(printer.progress, (p) => p.state === 'printing');
    await printer.pause();
    await until(printer.progress, (p) => p.state === 'paused');
    await printer.resume();
    const done = await until(printer.progress, (p) => p.state === 'finished');
    assert.equal(done.job?.progress, 100);
  },
);

// What the web app's "Send to printer" does: the daemon's route slices the STL for the chosen AMS tray and starts it.
void test(
  'send an STL to a simulated X2D through the printers api',
  {skip: !process.env.BAMBU_STUDIO_PATH && !existsSync(studio) && 'needs Bambu Studio'},
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'brim-x2d-'));
    const sim = await start({...defaults, dir, jobSeconds: 4, ssdp: false});
    t.after(() => sim.stop());
    // The route only connects to private LAN addresses; the simulator is on loopback.
    const api = printersApi({
      open: (_env, confirm) => connect({...mcpEnv(sim.config), BAMBU_STUDIO_PATH: studio}, confirm),
    });
    const server = createServer(api.middleware).listen(0);
    t.after(() => (server.close(), api.close()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${sim.config.serial}`;
    const connected = await fetch(base, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({host: '192.168.1.5', model: 'x2d', token: sim.config.token}),
    });
    assert.equal(connected.status, 200, await connected.clone().text());

    const stl = join(dir, 'cube.stl');
    cube(stl);
    // Tray 3 is PLA Matte, not the tray the MCP would pick by itself.
    const sent = await fetch(`${base}/print?name=cube&layer=0.2&infill=15&slot=3`, {
      method: 'POST',
      headers: {'content-type': 'model/stl'},
      body: readFileSync(stl),
    });
    const {dispatch, error} = await sent.json();
    assert.equal(sent.status, 200, error);
    assert.match(dispatch.recordId, /^[a-f\d-]{36}$/);
    assert.notEqual(dispatch.status, 'unconfirmed');

    sim.printer.nozzle = 220;
    sim.printer.bed = 55;
    const read = async () => (await (await fetch(base)).json()).progress as Progress;
    await until(read, (p) => p.state === 'printing');
    await until(read, (p) => p.state === 'finished');
  },
);
