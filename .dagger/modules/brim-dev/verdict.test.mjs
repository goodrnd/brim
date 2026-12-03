import assert from 'node:assert/strict';
import {test} from 'node:test';
import {brief, render, verdict} from './verdict.mjs';

const head = 'b'.repeat(40);
const bot = {__typename: 'Bot', login: 'github-actions'};
const review = (sha, rows) => ({
  author: bot,
  body: `# pi review\n\n| # | Priority | What goes wrong | Location |\n| --- | --- | --- | --- |\n${rows}\n\n<sub>Reviewed ${sha} with \`m\`. Comment \`/review\` to re-run.</sub>\n`,
});
const pull = (comments, state = 'SUCCESS') => ({
  title: 't',
  body: 'b',
  headRefOid: head,
  commits: {nodes: [{commit: {statusCheckRollup: {state}}}]},
  comments: {nodes: comments},
  reviewThreads: {nodes: []},
});
const old = review('aaaaaaa', '| F1 | P1 | Loses the draft | `a.ts:1` |\n| F2 | P3 | Slow | `a.ts:2` |');
const atHead = review('bbbbbbb', '| F1 | P3 | Slow | `a.ts:2` |');
const frames = ['01-1.jpg'];
const shown = [{claim: 'Saves the draft', status: 'shown', evidence: '/review/frames/01-1.jpg'}];
const fixed = {status: 'fixed'};
const say = (login, authorAssociation) => ({author: {__typename: 'User', login}, authorAssociation, body: login});

test('the three verdicts', () => {
  const pr = pull([old, review('bbbbbbb', '')]);
  const all = {'aaaaaaa-F1': fixed, 'aaaaaaa-F2': fixed};
  assert.equal(verdict(pr, {findings: all, claims: shown}, frames).verdict, 'merge');

  const minor = verdict(pr, {findings: {'aaaaaaa-F1': fixed}, claims: shown, questions: ['Why?']}, frames);
  assert.equal(minor.verdict, 'merge-with-comment');
  assert.deepEqual(minor.minor, ['aaaaaaa-F2 [P3] Slow', 'Question: Why?']);
  assert.equal(
    verdict(pr, {findings: {'aaaaaaa-F1': fixed}, claims: shown}, frames, true).verdict,
    'needs-improvement',
  );

  // An unjudged finding counts as still open.
  const open = verdict(pr, {findings: {'aaaaaaa-F2': fixed}, claims: shown}, frames);
  assert.equal(open.verdict, 'needs-improvement');
  assert.deepEqual(open.blocking, ['aaaaaaa-F1 [P1] Loses the draft']);
});

test('gates fail without a model: red checks, unreviewed head, no evidence', () => {
  for (const [pr, shots, reason] of [
    [pull([atHead], 'FAILURE'), frames, /Checks are failure/],
    [pull([atHead], null), frames, /Checks are missing/],
    [pull([old]), frames, /No pi review of the head commit bbbbbbb/],
    // Only the workflow's bot can vouch for a review.
    [pull([{...atHead, author: {__typename: 'User', login: 'github-actions'}}]), frames, /No pi review/],
    [pull([atHead]), [], /No screenshot or video/],
  ]) {
    assert.equal(brief(pr, shots), '');
    const result = verdict(pr, {claims: shown}, shots);
    assert.equal(result.verdict, 'needs-improvement');
    assert.match(result.blocking.join('\n'), reason);
  }
});

test('the model cannot talk a PR to merge', () => {
  const urgent = review('bbbbbbb', '| F1 | P1 | Loses the draft | `a.ts:1` |');
  // Nothing was committed after the head review, so "fixed" is not believed.
  assert.equal(
    verdict(pull([urgent]), {findings: {'bbbbbbb-F1': fixed}, claims: shown}, frames).verdict,
    'needs-improvement',
  );
  // A waived P1 still reaches a person.
  const waived = verdict(
    pull([urgent]),
    {findings: {'bbbbbbb-F1': {status: 'waived', reason: 'Owner <b>said</b> so @bob'}}, claims: shown},
    frames,
  );
  assert.equal(waived.verdict, 'merge-with-comment');
  assert.deepEqual(waived.minor, ['bbbbbbb-F1 [P1] Loses the draft (waived: Owner &lt;b>said&lt;/b> so @\u200Bbob)']);
  // A claim is shown only by a frame that exists; no claims is not a pass; a verdict in the reply is ignored.
  const pr = pull([review('bbbbbbb', '')]);
  for (const claims of [
    [{claim: 'x', status: 'shown', evidence: '09-9.jpg'}],
    [{claim: 'x', status: 'contradicted'}],
    [],
    'shown',
  ]) {
    assert.equal(verdict(pr, {verdict: 'merge', claims}, frames).verdict, 'needs-improvement');
  }
  assert.equal(verdict(pr, {claims: shown}, frames).verdict, 'merge');
});

test('a re-run on the same commit replaces its earlier review; the brief lists what to judge', () => {
  const pr = pull([old, review('bbbbbbb', '| F1 | P1 | Old run | `a.ts:1` |'), atHead]);
  const text = brief(pr, frames);
  assert.match(text, /^Finding IDs to judge: aaaaaaa-F1, aaaaaaa-F2, bbbbbbb-F1\n\nEvidence frames: 01-1\.jpg\n/);
  assert.doesNotMatch(text, /Old run/);
  const result = verdict(pr, {findings: {'aaaaaaa-F1': fixed, 'aaaaaaa-F2': fixed}, claims: shown}, frames);
  assert.equal(
    render(result),
    '**Verdict:** 💬 merge with comment\n\n### To mention when merging\n\n- bbbbbbb-F1 [P3] Slow\n',
  );
});

test('only comments from people with repo access reach the model', () => {
  const text = brief(pull([atHead, say('owner', 'OWNER'), say('stranger', 'NONE')]), frames);
  assert.match(text, /"owner"/);
  assert.doesNotMatch(text, /stranger/);
});
