#!/usr/bin/env node
// Usage: review.mjs <model> <prompt> [@file...]. Prints the answer to the rubric and prompt, like `pi --print`.
// The run is durable: its state lives in REVIEW_STATE_DIR, keyed by everything it is asked, so a run that a crash or a
// failed request cut off resumes from its last committed step when started again with the same input.
// Exit codes: 0 answered, 2 usage, 3 answered without text (its state is gone, so a retry starts over), else retryable.
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import process from 'node:process';
import {URL} from 'node:url';
import {confine} from './confine.mjs';
import {BACKGROUND_CONTEXT as context} from '@earendil-works/chord/context';
import {builtinModels} from '@earendil-works/pi-ai/providers/all';
import {createFindTool, createGrepTool, createLsTool, createReadTool} from '@earendil-works/pi-coding-agent';
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  section,
} from '@earendil-works/pi-durable';
import {openNodeSqliteStorage} from '@earendil-works/pi-durable/storage/sqlite/node';

const [model, prompt, ...files] = process.argv.slice(2);
const slash = model?.indexOf('/') ?? -1;
if (slash < 1 || !prompt) {
  process.stderr.write('usage: review.mjs <provider/model> <prompt> [@file...]\n');
  process.exit(2);
}

// The same attachments pi's @file arguments make: text inline, images as image blocks.
const content = [];
let text = '';
for (const file of ['@rubric.md', ...files]) {
  const path = resolve(file.replace(/^@/, ''));
  const bytes = readFileSync(path);
  const image = /\.(jpe?g|png)$/i.exec(path);
  if (image) {
    const mimeType = image[1].toLowerCase() === 'png' ? 'image/png' : 'image/jpeg';
    content.push({type: 'image', data: bytes.toString('base64'), mimeType});
    text += `<file name="${path}"></file>\n`;
  } else if (bytes.length > 0) {
    text += `<file name="${path}">\n${bytes.toString('utf8')}\n</file>\n`;
  }
}
content.unshift({type: 'text', text: `${text}${prompt}`});

// The code under review reaches the model through tools, so the diff is part of the key; so is the runtime version,
// whose stored state a newer one may not read.
const diff = readFileSync('pr.diff', 'utf8');
const {version} = JSON.parse(
  readFileSync(new URL('node_modules/@earendil-works/pi-durable/package.json', import.meta.url)),
);
const key = createHash('sha256')
  .update(JSON.stringify([version, model, process.env.REVIEW_KEY ?? '', diff, content]))
  .digest('hex')
  .slice(0, 32);
const dir = process.env.REVIEW_STATE_DIR ?? '/state';
mkdirSync(dir, {recursive: true});
const statePath = `${dir}/${key}.sqlite`;
const forget = (path) => ['', '-wal', '-shm'].forEach((suffix) => rmSync(path + suffix, {force: true}));
// Runs nobody resumed within a day are abandoned; they hold PR source, so do not keep them.
for (const name of readdirSync(dir)) {
  // A concurrent run may delete its own file between the listing and the stat.
  const stat = name.endsWith('.sqlite') && statSync(`${dir}/${name}`, {throwIfNoEntry: false});
  if (stat && Date.now() - stat.mtimeMs > 86_400_000) {
    forget(`${dir}/${name}`);
  }
}
if (process.env.REVIEW_FRESH) {
  forget(statePath);
}

// pi's read-only tools, run as durable tool tasks. They only read, so a call cut off by a crash may run again.
// They reach only the source and the review directory: tool results are saved, so reading /proc or the key's env
// would put the key in the state volume.
const cwd = process.cwd();
const roots = [cwd, '/src'].filter((root) => existsSync(root));
const tools = [createReadTool(cwd), createGrepTool(cwd), createFindTool(cwd), createLsTool(cwd)].map((tool) =>
  defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    replay: 'safe',
    execute: async (args, api, ctx) => ({
      output: (await tool.execute(api.callId, {...args, path: confine(args.path ?? '.', cwd, roots)}, ctx.abortSignal))
        .content,
    }),
  }),
);
const registry = createRegistry();
registry.install(
  defineExtension({
    name: 'review',
    tools,
    sections: [
      section('preamble', () => 'You are pi, a careful code reviewer. You have read-only tools; absolute paths work.', {
        tag: false,
      }),
    ],
  }),
);

const harness = await Harness.open(
  await openNodeSqliteStorage(statePath),
  {models: builtinModels(), registry},
  context,
);
let status = 1,
  finished = false;
try {
  const root = await harness.root(context, {
    agent: {model: {provider: model.slice(0, slash), modelId: model.slice(slash + 1)}, thinkingLevel: 'medium'},
  });
  harness.resume();
  // The same request ID finds the input an earlier attempt admitted instead of asking again.
  let settled = await (await root.submit({type: 'input', content, requestId: 'review'}, context)).wait(context);
  if (settled.status === 'unanswered') {
    process.stderr.write(`resuming a run that ended without an answer (${settled.reason})\n`);
    settled = await (await root.submit({type: 'continue'}, context)).wait(context);
  }
  if (settled.status === 'done') {
    finished = true;
    const entry = await root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
    const answer = entry?.model?.[0]?.content ?? [];
    const text = answer.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
    if (text) {
      process.stdout.write(text);
      status = 0;
    } else {
      process.stderr.write('pi answered without any text\n');
      status = 3;
    }
  } else {
    process.stderr.write(`pi did not answer: ${settled.reason ?? settled.status}\n`);
  }
} finally {
  await harness.close(context);
}
// A finished review starts fresh next time; an unfinished one keeps its state to resume.
if (finished) {
  forget(statePath);
}
process.exitCode = status;
