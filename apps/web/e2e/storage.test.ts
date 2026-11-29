/**
 * Storage end to end: the dev server with the daemon's API, its SQLite db and file bucket in a temp dir, driven by Chromium.
 * Checks what a person sees survive a reload, including imported meshes, and the pages that save through it:
 * Gridfinity and the filament catalog.
 * Needs Playwright's Chromium (`npx playwright install chromium-headless-shell`).
 */
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium, type Page} from 'playwright';
import {createServer} from 'vite';

// A one-triangle binary STL.
function stl() {
  const buf = Buffer.alloc(84 + 50);
  buf.writeUInt32LE(1, 80);
  [0, 0, 0, 10, 0, 0, 0, 10, 0].forEach((v, i) => buf.writeFloatLE(v, 84 + 12 + i * 4));
  return buf;
}

async function start(t: TestContext) {
  const data = await mkdtemp(join(tmpdir(), 'brim-e2e-store-'));
  t.after(() => rm(data, {recursive: true, force: true}));
  process.env.BRIM_DATA = data;
  // No LLM in tests: prompts go through the rule-based parser.
  process.env.BRIM_MODEL = 'none/none';
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    server: {port: 0, host: '127.0.0.1'},
    logLevel: 'silent',
  });
  await vite.listen();
  t.after(() => vite.close());
  const url = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}/`;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.on('dialog', (d) => void (d.type() === 'prompt' ? d.accept('Desk organiser') : d.accept()));
  return {data, url, page, browser};
}

async function signIn(page: Page) {
  await page.getByLabel('Username').fill('demo');
  await page.getByLabel('Password').fill('brim');
  await page.getByRole('button', {name: 'Sign in'}).click();
  await page.getByRole('navigation', {name: 'Workflow'}).waitFor();
}

/** Waits for the debounced save to reach the server. */
const saved = (page: Page, collection: string) =>
  page.waitForResponse((r) => r.url().endsWith(`/api/state/${collection}`) && r.request().method() === 'PATCH');

void test('parts, imported meshes, projects, notes and files survive a reload', async (t) => {
  const {data, url, page} = await start(t);
  await page.goto(url);
  await signIn(page);

  // A generated part.
  await page.goto(`${url}#/design`);
  await page.getByLabel('Describe the part').fill('box 80 x 50 x 30 with 2mm walls');
  let save = saved(page, 'parts');
  await page.getByRole('button', {name: 'Create part'}).click();
  await page.waitForURL(/#\/part\/.+\/refine/);
  await save;
  const boxUrl = page.url();

  // An imported mesh: the case localStorage could not keep.
  await page.goto(`${url}#/library`);
  save = saved(page, 'parts');
  await page.locator('input[type=file]').setInputFiles({name: 'bracket.stl', mimeType: 'model/stl', buffer: stl()});
  await page.waitForURL(/#\/part\/.+\/refine/);
  await save;
  const meshUrl = page.url();

  // A project with a note.
  await page.goto(`${url}#/library/projects`);
  save = saved(page, 'projects');
  await page.getByRole('button', {name: 'New project'}).first().click();
  await page.waitForURL(/#\/project\//);
  await save;
  await page.getByRole('button', {name: 'Add note'}).click();
  save = saved(page, 'notes');
  await page.getByRole('textbox', {name: 'Note 1'}).fill('M3 screws, 12 mm');
  await save;

  // A file, kept as uploaded.
  await page.goto(`${url}#/library/files`);
  await page.getByRole('button', {name: 'Upload file'}).first().waitFor();
  const uploaded = page.waitForResponse((r) => r.url().includes('/api/files?name='));
  await page.getByLabel('File to upload').setInputFiles({
    name: 'datasheet.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 brim'),
  });
  assert.equal((await uploaded).status(), 201);
  await page.getByRole('link', {name: 'datasheet.pdf'}).waitFor();

  // A fresh browser profile: nothing comes from localStorage, everything from the server.
  await page.evaluate(() => localStorage.clear());
  await page.context().clearCookies();
  await page.goto(url);
  await signIn(page);

  await page.goto(`${url}#/library`);
  await page.getByRole('tab', {name: 'Parts (2)'}).waitFor();
  await page.getByRole('link', {name: 'bracket'}).first().waitFor();
  await page.goto(meshUrl);
  await page.getByText('Imported bracket.stl').first().waitFor();
  assert.equal(await page.getByText('Part not found').count(), 0);
  await page.goto(boxUrl);
  assert.equal(await page.getByText('Part not found').count(), 0);

  await page.goto(`${url}#/library/projects`);
  await page.getByRole('link', {name: 'Desk organiser'}).click();
  assert.equal(await page.getByRole('textbox', {name: 'Note 1'}).inputValue(), 'M3 screws, 12 mm');

  await page.goto(`${url}#/library/files`);
  const download = page.waitForEvent('download');
  await page.getByRole('link', {name: 'datasheet.pdf'}).click();
  assert.equal((await download).suggestedFilename(), 'datasheet.pdf');

  // Deleting the File removes its bytes from the bucket.
  await page.getByRole('button', {name: 'Delete datasheet.pdf'}).click();
  await page.getByText('No files yet').waitFor();
  const blobs = (await readdir(join(data, 'files'), {recursive: true})).filter((f) => /[0-9a-f]{64}$/.test(f));
  assert.equal(blobs.length, 1, 'only the bracket mesh is left');
});

void test('Gridfinity builds the latest size and warns only without server storage', async (t) => {
  const {url, page} = await start(t);
  await page.goto(`${url}#/gridfinity`);
  await signIn(page);
  await page.getByRole('heading', {name: 'Gridfinity'}).waitFor();
  const warning = page.getByText(/Export it as an STL/);
  assert.equal(await warning.count(), 0);
  await page.route('**/api/state', (r) => r.fulfill({status: 404, contentType: 'text/plain'}));
  await page.reload();
  await warning.waitFor();
  await page.getByRole('button', {name: 'More width'}).dblclick();
  await page.getByText(/167\.5 × 41\.5 × 24\.8 mm/).waitFor();
  await page.getByRole('button', {name: 'Create part'}).click();
  await page.waitForURL(/#\/part\/.+\/refine/);
});

void test('a file becomes a part with "Make part"', async (t) => {
  const {url, page} = await start(t);
  await page.goto(url);
  await signIn(page);
  await page.goto(`${url}#/library/files`);
  await page.getByLabel('File to upload').setInputFiles({name: 'hook.stl', mimeType: 'model/stl', buffer: stl()});
  await page.getByRole('button', {name: 'Make part'}).click();
  await page.waitForURL(/#\/part\/.+\/refine/);
  await page.getByText('Imported hook.stl').first().waitFor();
  // The File stays as the original.
  await page.goto(`${url}#/library/files`);
  await page.getByRole('link', {name: 'hook.stl'}).waitFor();
});

// Product pages saved from the shop, shared with the store's tests.
const fixture = (slug: string) =>
  readFile(new URL(`../../../packages/store/test/fixtures/${slug}.html`, import.meta.url), 'utf8');

void test('the filament catalog loads from the shop, filters, and keeps the spools on hand', async (t) => {
  // The dev server runs in this process, so its requests to the shop are answered here from saved pages.
  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const at = new URL(typeof input === 'object' && 'url' in input ? input.url : input);
    if (at.hostname !== 'eu.store.bambulab.com') {
      return real(input, init);
    }
    const slug = at.pathname.split('/products/')[1];
    return new Response(
      slug
        ? await fixture(slug)
        : at.searchParams.get('page') === '1'
          ? '<a href="/en/products/pa6-cf"></a><a href="/en/products/tpu-85a-tpu-90a"></a>'
          : '',
    );
  });
  const {url, page} = await start(t);
  // The cards' images are on the shop's CDN.
  await page.route(/^https:/, (r) => r.abort());
  await page.goto(url);
  await signIn(page);

  await page.route('**/api/filaments', (r) => r.fulfill({status: 503}), {times: 1});
  await page.getByRole('link', {name: 'Filament'}).click();
  await page.getByRole('button', {name: 'Retry loading catalog'}).click();
  await page.getByRole('heading', {name: 'No catalog yet'}).waitFor();
  await page.getByText('Choosing a filament:', {exact: false}).click();
  await page.getByRole('link', {name: 'PA6-CF', exact: true}).waitFor();
  await page.getByText(/hardened-steel 0\.6 mm nozzle/).waitFor();
  await page.getByRole('button', {name: 'Load catalog'}).click();
  await page.getByRole('status').filter({hasText: 'Finding products on collection page'}).waitFor();
  await page.getByRole('heading', {name: 'Bambu Lab EU · Manual refresh'}).waitFor();
  await page.getByRole('button', {name: 'Stop refresh'}).click();
  await page.getByText(/^Refresh stopped/).waitFor();
  await page.getByRole('button', {name: 'Load catalog'}).click();
  await page.getByText(/of 2 product pages read/).waitFor();
  // Four requests to the shop, two seconds apart.
  await page.getByText(/^Updated /).waitFor({timeout: 30_000});
  const cards = page.locator('.filament');
  assert.equal(await cards.count(), 14);
  await page.getByText('Store', {exact: true}).click();
  await page.getByRole('heading', {name: 'Bambu Lab EU · 14 colours'}).waitFor();
  await page.getByText('Type', {exact: true}).click();
  await page.getByRole('heading', {name: 'TPU · 13 colours'}).waitFor();
  await page.getByRole('heading', {name: 'PA6 · 1 colour'}).waitFor();
  await page.getByRole('heading', {level: 3, name: 'PA6-CF · 1 colour'}).waitFor();
  await page.getByRole('heading', {level: 3, name: 'TPU 85A / TPU 90A · 13 colours'}).waitFor();

  await page.getByRole('button', {name: 'Show PA6-CF in catalog'}).click();
  await page.getByText('1 colour · PA6-CF', {exact: true}).waitFor();
  await cards.getByText('PA6-CF nozzle and setup guide').click();
  await cards.getByText(/hardened-steel 0\.6 mm nozzle/).waitFor();
  await page.getByRole('searchbox', {name: 'Search filaments'}).fill('missing');
  await page.getByText('No colours match these filters.').waitFor();
  await page.getByRole('button', {name: 'Clear filters'}).click();
  assert.equal(await cards.count(), 14);
  await page.getByRole('searchbox', {name: 'Search filaments'}).fill('pa6 72100');
  await page.getByRole('heading', {name: 'Black'}).waitFor();
  assert.equal(await cards.count(), 1);
  const buy = page.getByRole('link', {name: /^Buy PA6-CF Black, Filament with spool \/ 1 kg, /});
  assert.match((await buy.getAttribute('href')) ?? '', /^https:\/\/eu\.store\.bambulab\.com\/products\/pa6-cf\?id=/);

  const more = page.getByRole('button', {name: 'One spool more of PA6-CF Black'});
  await page.route('**/api/filaments/bambu-eu-72100', (r) => r.fulfill({status: 503}), {times: 1});
  await more.click();
  await page.getByRole('button', {name: 'Retry saving PA6-CF Black'}).click();
  await page.getByText('1 spool on hand', {exact: true}).waitFor();
  // Both clicks land before the server can acknowledge the first one.
  const release = Promise.withResolvers<void>();
  await page.route(
    '**/api/filaments/bambu-eu-72100',
    async (route) => {
      await release.promise;
      await route.continue();
    },
    {times: 1},
  );
  try {
    await more.dblclick();
  } finally {
    release.resolve();
  }
  await page.getByText('3 spools on hand', {exact: true}).waitFor();
  assert.ok(await more.evaluate((button) => button === document.activeElement));
  await page.getByRole('button', {name: 'One spool fewer of PA6-CF Black'}).click();
  await page.getByText('2 spools on hand', {exact: true}).waitFor();

  await page.reload();
  await page.getByText('My spools (2)').click();
  await page.getByText('2 spools on hand', {exact: true}).waitFor();
  assert.equal(await cards.count(), 1);
});

void test('a save a closing page could not send is sent on the next visit', async (t) => {
  const {url, page} = await start(t);
  await page.goto(url);
  await signIn(page);
  // What `save` leaves behind when the body is too big for a keepalive request.
  await page.evaluate(() =>
    localStorage.setItem(
      'brim-unsent-projects',
      JSON.stringify({put: [{id: 'late', name: 'Late save', edited: 1}], remove: []}),
    ),
  );
  await page.goto(`${url}#/library/projects`);
  await page.reload();
  await page.getByRole('link', {name: 'Late save'}).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('brim-unsent-projects')), null);
});

void test('a storage error at start is shown, not papered over with browser storage', async (t) => {
  const {url, page} = await start(t);
  await page.route('**/api/state', (r) =>
    // A proxy or middleware error page, not the API's JSON: still an error, not "no server".
    r.fulfill({status: 500, contentType: 'text/html', body: '<h1>disk full</h1>'}),
  );
  await page.goto(url);
  await page.getByRole('alert').filter({hasText: 'disk full'}).waitFor();
});
