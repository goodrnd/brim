# pi-durable review: checkpoint, 2026-12-03

Where the work on the gaps in [pi-durable-review-next.md](pi-durable-review-next.md) stands, for whoever picks it up.

## Situation

- **No code has changed since `8d00206`.** This session read the code and the libraries and planned; it wrote nothing
  but this file. `npm run lint`, `npm run fmt:check` and `npm test` pass locally with it added.
- PR #22's checks (`build`, `lint`, `format`, `test`, `end-to-end`, `sim`, `load`) are green on `8d00206`.
- **The `pi review` workflow has not run on this PR.** Its `pull_request_target` run failed at startup with zero jobs
  (run 47074831096). So did the one for PR #21 the same morning, on a workflow file that had passed on 2026-12-01.
  The cause is not known and was not investigated; it does not look like something this branch introduced.
- Even once that works, `/review` checks out the base SHA and loads the Dagger module from there. The `review.mjs` in
  this PR runs in Actions only after the PR merges. Before that, only a local `dagger call review` exercises it.
- No live model run was possible here: the shell has no `OPENCODE_API_KEY` and `op` is not signed in. The resume
  behaviour described under "Works today" was not re-checked in this session.

## What the reading found

Each item is from reading source or registry metadata. None was confirmed by running the review.

1. **pi-durable 1.8.0 came out today and does not close gap 5.** Its `dist/tools` still holds only `read`, `write`,
   `edit` and `bash`, so the pi-coding-agent dependency stays. All four `@earendil-works/*` packages are at 1.8.0;
   the repo pins 1.7.0. 1.8.0 migrates the SQLite schema, which is safe here because the run key includes the
   pi-durable version.
2. **`grep` and `find` appear to download `rg` and `fd` at run time.** pi-coding-agent's `ensureTool` looks in its own
   bin directory, then on `PATH`, then fetches a GitHub release unless `PI_OFFLINE` is set. The `pi` container is
   `node:25.8.1-bookworm-slim` with neither binary installed, so the first search in each run would fetch an unpinned
   binary into the container that holds the API key. `main` behaves the same way. To confirm: run `grep` in the `pi`
   container with `PI_OFFLINE=1` and see whether it fails.
3. **The saved state and any transcript can contain the API key.** The tools can read `/proc/self/environ`, and tool
   results are stored in SQLite. `review.sh` checks only the final answer for key substrings. Anything that leaves the
   container beyond the answer (gap 4's transcript, gap 1's state file) needs the tools confined first.
4. **`actions/cache` is a poor fit for gap 1.** The v6.1.0 notes say `pull_request_target` runs will get read-only
   cache tokens, and a denied save only warns. `pi-review.yml` runs on that trigger, so an artifact is the safer
   carrier. An artifact on a public repo can be downloaded by any signed-in user, which is why item 3 comes first.
5. **A transcript is easy to read out.** `Conversation.entries(query, limit, cursor, context)` pages the committed
   `EntryRecord`s, and `model` on each holds the messages, tool calls included.
6. **Gap 6's test is feasible offline.** pi-ai ships a faux provider (`@earendil-works/pi-ai/providers/faux`) whose
   replies can be functions of the request, so two processes can share one script of replies. `review.mjs` calls
   `builtinModels()` at the top level, so it needs the split `triage.mjs` and `verdict.mjs` already have: an exported
   function, and the CLI under `import.meta.main`. The `test` check mounts the module without `pi/node_modules`, so
   this test has to run in the `pi` container.

## Proposed order

Nothing here is decided. Each step is useful alone and unblocks the next.

1. **Confine the tools** to `/src` and `/review` with a `beforeTool` hook that resolves the `path` argument with
   `realpath` (a PR can add a symlink) and blocks anything outside. Install `ripgrep` and `fd-find` in the `pi`
   container and set `PI_OFFLINE=1`. This closes item 2 and makes item 3 safe to build on.
2. **Split `review.mjs` and add the faux-provider test** (gap 6): one uninterrupted run, one killed after the first
   tool result and resumed, same answer; plus a case for the path gate.
3. **Surface what pi read** (gap 4): write the list of tool calls (name and arguments, no file contents) next to the
   answer and put it in the PR comment as a collapsed block above the footer. Apply the key substring check to it.
   Two parsers read that comment and must still pass: the footer regex in `verdict.mjs`, and the `<summary>` scan for
   finding IDs in `triage.mjs`. `review` returns `File!` today, so it needs either a `Directory!` return or a second
   function.
4. **Carry state across jobs** (gaps 1 and 2): a Dagger function that copies `/state` out of the cache volume, a
   workflow step with `if: failure() || cancelled()` that uploads it with `retention-days: 1`, and a step on the next
   `/review` that restores it for the same head SHA (needs `actions: read`). Give `review.sh` a deadline shorter than
   the job's 20 minutes, so the upload step still has time. Whether the engine and its cache volume survive a
   timed-out `dagger call` within the job is an assumption; test it before building on it.
5. **Decide on 1.8.0** separately. It brings nothing these steps need.

Gap 3 (triage is not durable) stays as it is: it is cheap and idempotent.

## Pins looked up

Re-check before use; major tags move.

- `actions/cache` v6.1.0: `55cc8345863c7cc4c66a329aec7e433d2d1c52a9`
- `actions/upload-artifact` v7: `cf430e030ddbb5b0abf93d22962f4752f3646cd9`
- The workflows use `actions/checkout@v4` by tag, while the Dagger action is pinned by SHA.

## Local setup

- `npm ci` in `.dagger/modules/brim-dev/pi` installs pi-durable for reading and for the offline test.
- The module needs Dagger `v1.0.0-beta.28` and a running Docker.
- A live review needs `OPENCODE_API_KEY`; `.env.op` holds its 1Password reference.

## Before this PR merges

- Find out why `pi review` fails at startup, or the merged workflow cannot be seen working.
- Update the PR body's Evidence section with whatever is actually run.
