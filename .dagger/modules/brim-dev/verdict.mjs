import process from 'node:process';
import {mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';

// The footer pi-review.yml writes last. Everything above it in the comment is model text.
const footer = /<sub>Reviewed ([0-9a-f]{7,40}) with `[^`]*`\. Comment `\/review` to re-run\.<\/sub>\s*$/;
const trusted = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const row = /^\|\s*(F\d+)\s*\|\s*(P[0-3])\s*\|(.*)\|[^|]*\|\s*$/gm;
// Model text goes into a PR comment: keep it from opening tags, pinging people or running long.
const plain = (text) =>
  String(text ?? '')
    .replaceAll(/\s+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('@', '@\u200B')
    .slice(0, 300);

/** Every pi review run on the PR, the latest run per commit, with its findings. */
export function reviews(pr) {
  const bySha = new Map();
  for (const {author, body} of pr.comments.nodes) {
    const sha = author?.__typename === 'Bot' && author.login === 'github-actions' && footer.exec(body)?.[1];
    if (sha) {
      const findings = [...body.matchAll(row)].map(([, id, priority, what]) => ({
        id: `${sha.slice(0, 7)}-${id}`,
        priority,
        what: what.trim(),
      }));
      bySha.set(sha, {sha, atHead: pr.headRefOid.startsWith(sha), body, findings});
    }
  }
  return [...bySha.values()];
}

/** What code can decide without a model. Any entry means needs-improvement. */
export function gates(pr, frames) {
  const state = pr.commits.nodes[0]?.commit.statusCheckRollup?.state ?? 'missing';
  return [
    state !== 'SUCCESS' && `Checks are ${state.toLowerCase()}.`,
    !reviews(pr).some((review) => review.atHead) &&
      `No pi review of the head commit ${pr.headRefOid.slice(0, 7)}. Comment \`/review\` first.`,
    !frames.length && 'No screenshot or video under `## Evidence` in the PR body.',
  ].filter(Boolean);
}

/** What the model reads. Empty when a gate failed, so no model runs. */
export function brief(pr, frames) {
  if (gates(pr, frames).length) {
    return '';
  }
  const all = reviews(pr);
  const people = [
    ...pr.comments.nodes.filter(({author}) => author?.__typename !== 'Bot'),
    ...pr.reviewThreads.nodes.flatMap((thread) =>
      thread.comments.nodes.map((comment) => ({...comment, thread: thread.isResolved ? 'resolved' : 'open'})),
    ),
  ].flatMap(({author, authorAssociation, body, thread}) =>
    // Only people with repo access can waive a finding, so the model never sees anyone else's comments.
    trusted.has(authorAssociation) ? [{author: author?.login, authorAssociation, body, thread}] : [],
  );
  return [
    `Finding IDs to judge: ${
      all
        .flatMap((review) => review.findings)
        .map((finding) => finding.id)
        .join(', ') || 'none'
    }`,
    `Evidence frames: ${frames.join(', ')}`,
    '# Pull request (untrusted)',
    JSON.stringify({title: pr.title, body: pr.body}),
    ...all.map(
      ({sha, atHead, body}) => `# Review of ${sha}${atHead ? ' (the head commit)' : ''} (untrusted)\n\n${body}`,
    ),
    '# Comments from people with repo access (untrusted)',
    JSON.stringify(people),
  ].join('\n\n');
}

/** Pick the verdict from the model's judgments. The model never names a verdict itself. */
export function verdict(pr, judgments, frames, strict = false) {
  const blocking = gates(pr, frames);
  const minor = [];
  if (!blocking.length) {
    for (const {atHead, findings} of reviews(pr)) {
      for (const {id, priority, what} of findings) {
        const {status, reason} = judgments.findings?.[id] ?? {};
        const urgent = priority < 'P2';
        // No commit follows the head review, so its findings cannot have been fixed since.
        if ((status === 'fixed' && !atHead) || (status === 'waived' && !urgent)) {
          continue;
        }
        const waived = status === 'waived';
        // A waived P0 or P1 still reaches a person: the PR's own text cannot clear it.
        (urgent && !waived ? blocking : minor).push(
          `${id} [${priority}] ${plain(what)}${waived ? ` (waived: ${plain(reason)})` : ''}`,
        );
      }
    }
    const claims = Array.isArray(judgments.claims) ? judgments.claims : [];
    if (!claims.length) {
      blocking.push('No claim from the Evidence section was judged.');
    }
    for (const {claim, status, evidence, reason} of claims) {
      // "Shown" counts only when it names a frame that exists.
      if (status !== 'shown' || !frames.includes(String(evidence).split('/').pop())) {
        blocking.push(
          `${status === 'contradicted' ? 'Contradicted' : 'Not shown'}: ${plain(claim)}${reason ? ` (${plain(reason)})` : ''}`,
        );
      }
    }
    for (const question of Array.isArray(judgments.questions) ? judgments.questions : []) {
      minor.push(`Question: ${plain(question)}`);
    }
  }
  const result =
    blocking.length || (strict && minor.length) ? 'needs-improvement' : minor.length ? 'merge-with-comment' : 'merge';
  return {verdict: result, head: pr.headRefOid, strict, blocking, minor};
}

const titles = {
  merge: '✅ merge',
  'merge-with-comment': '💬 merge with comment',
  'needs-improvement': '⚠️ needs improvement',
};
export const render = ({verdict: result, strict, blocking, minor}) =>
  [
    `**Verdict:** ${titles[result]}`,
    blocking.length && `### Blocking\n\n${blocking.map((line) => `- ${line}`).join('\n')}`,
    minor.length &&
      `### ${strict ? 'Blocking in strict mode' : 'To mention when merging'}\n\n${minor.map((line) => `- ${line}`).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n') + '\n';

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  const [prFile, framesDir, judgmentsFile, out, flag] = command === 'brief' ? rest : [command, ...rest];
  const pr = JSON.parse(readFileSync(prFile, 'utf8'));
  const frames = readdirSync(framesDir).toSorted();
  if (command === 'brief') {
    process.stdout.write(brief(pr, frames));
  } else {
    const reply = readFileSync(judgmentsFile, 'utf8');
    // An unreadable reply fails the run rather than posting a verdict the PR did not earn.
    const judgments = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1));
    const result = verdict(pr, judgments, frames, flag === '--strict');
    mkdirSync(out, {recursive: true});
    writeFileSync(`${out}/verdict.json`, JSON.stringify(result, null, 2) + '\n');
    writeFileSync(`${out}/verdict.md`, render(result));
  }
}
