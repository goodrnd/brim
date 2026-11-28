import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';
import {triage} from './triage.mjs';

const {Response} = globalThis;
const dir = mkdtempSync(join(tmpdir(), 'brim-triage-'));
after(() => rmSync(dir, {recursive: true, force: true}));
const root = join(dir, 'src'),
  patch = join(dir, 'pr.diff');
mkdirSync(root);
writeFileSync(join(root, 'save.js'), 'save(draft);\n');
const diff = '--- a/save.js\n+++ b/save.js\n@@ -1 +1 @@\n-save();\n+save(draft);\n';
writeFileSync(patch, diff);
const ids = ['F1', 'F2', 'F3', 'F4'];
const review = '### Findings\n\n' + ids.map((id) => `| ${id} | P2 | Claim ${id} | \`save.js:1\` |\n`).join('');
const options = Object.fromEntries(
  ids.map((id) => [
    id,
    {
      fix: `Fix ${id} locally.`,
      defer: 'Wait until the format is public.',
      dismiss: 'The existing guard covers this case.',
      human: 'Must draft edits survive a reload?',
    },
  ]),
);
const raw = review + '\n<!-- jev-options -->\n' + JSON.stringify(options);
const setup = {root, patch, key: 'test-key'};

test('one grounded Jev request; render every ID with its selected reason above the untouched review', async () => {
  const result = await triage(raw, {
    ...setup,
    request: async (url, init) => {
      assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
      assert.equal(init.headers.Authorization, 'Bearer test-key');
      const {model, questions, state} = JSON.parse(init.body);
      assert.equal(model, 'jev-latest');
      assert.deepEqual(Object.keys(questions), ids);
      assert.match(questions.F2.instructions, /F2/);
      assert.equal(state.diff, diff);
      assert.equal(state.source.F1.text, 'save(draft);\n');
      const answers = Object.fromEntries(
        ['fix', 'defer', 'dismiss', 'dismiss'].map((choice, i) => [
          ids[i],
          {type: 'choice', choice, probabilities: {[choice]: i === 3 ? 0.45 : 0.9}},
        ]),
      );
      return Response.json({answers});
    },
  });
  const [actions, rest] = result.split('\n---\n\n## Review\n\n');
  assert.ok(actions.startsWith('## Recommended actions'));
  assert.equal(rest, review);
  for (const line of [
    '| F1 | **Fix now** | 90% | Fix F1 locally. |',
    '| F4 | **Human call** | leaned Dismiss 45% | Must draft edits survive a reload? |',
    '| F2 | **Defer** | 90% | Wait until the format is public. |',
    '| F3 | **Dismiss** | 90% | The existing guard covers this case. |',
  ]) {
    assert.ok(actions.includes(line), line);
  }
  // Rows follow labels order: Fix now, Human call, Defer, Dismiss.
  assert.ok(actions.indexOf('| F4 |') < actions.indexOf('| F2 |'));
  assert.equal(actions.match(/<details>/g).length, ids.length + 1);
  assert.ok(!result.includes('jev-options'));
});

test('no findings, no key, incomplete options or escaping symlink: no API call', async () => {
  let calls = 0;
  const config = {
    ...setup,
    request: () => {
      calls++;
    },
  };
  assert.equal(await triage('Looks good.\n', config), '## Review\n\nLooks good.\n');
  symlinkSync(patch, join(root, 'link.js'));
  const linkPatch = join(dir, 'link.diff');
  writeFileSync(linkPatch, diff.replaceAll('save.js', 'link.js'));
  for (const [input, cfg] of [
    [raw, {...config, key: ''}],
    [review, config],
    [raw.replace('"F2":', '"F5":'), config],
    [raw.replaceAll('save.js', 'link.js'), {...config, patch: linkPatch}],
  ]) {
    const output = await triage(input, cfg);
    assert.match(output, /^## Recommended actions\n\n> \*\*Untriaged:/);
    assert.ok(!output.includes('jev-options'));
  }
  assert.equal(calls, 0);
});

test('provider or schema failure preserves the full review, without private options or error bodies', async () => {
  for (const request of [
    () => {
      throw new Error('private details');
    },
    () => new Response('private details', {status: 429}),
    () => Response.json({answers: {}}),
  ]) {
    const result = await triage(raw, {...setup, request});
    assert.match(result, /^## Recommended actions\n\n> \*\*Untriaged:/);
    assert.ok(result.endsWith(review));
    assert.doesNotMatch(result, /jev-options|private details/);
  }
});

test('model text cannot split table columns or close the accordions', async () => {
  const hostile = globalThis.structuredClone(options);
  hostile.F1.fix = 'Use a | b </details> & more.';
  const answers = Object.fromEntries(ids.map((id) => [id, {type: 'choice', choice: 'fix', probabilities: {fix: 0.9}}]));
  const result = await triage(review + '\n<!-- jev-options -->\n' + JSON.stringify(hostile), {
    ...setup,
    request: async () => Response.json({answers}),
  });
  assert.ok(result.includes(String.raw`Use a \| b &lt;/details> &amp; more.`));
  assert.doesNotMatch(result, /<\/details> &/);
});
