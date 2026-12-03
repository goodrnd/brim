# pi-durable review: what's next

`/review` and `/mergeable` run pi on pi-durable (`.dagger/modules/brim-dev/pi/review.mjs`) instead of `pi --print`.
State is a SQLite file per run in the `brim-pi-review-state` Dagger cache volume. `review.sh` retries a cut-off run
twice, resuming it, and starts over on the last attempt.

## Works today

- A run killed mid-turn resumes from its last committed step on the next attempt (checked locally with `kill -9`).
- A failed model request is retried by pi-durable itself (3 retries with backoff) before the attempt fails.
- The key covers the pi-durable version, model, prompt, attachments and `pr.diff`, so a new push starts fresh.
- Finished runs delete their state; runs left for more than a day are deleted on the next start.
- Tools read only `/src` and `/review` (`pi/confine.mjs`, symlinks resolved), and `rg`/`fd` come from Debian with
  `PI_OFFLINE=1`, so pi never downloads a binary into the container that holds the key.

## Gaps

1. **No durability across GitHub Actions jobs.** The runner's Dagger engine is thrown away after each job, and the
   cache volume with it. Resuming only works within one job (the `review.sh` retries) or on a persistent engine
   (a devbox, a self-hosted runner). To resume a job that GitHub timed out or cancelled, persist `/state` outside the
   engine: Dagger Cloud cache volumes, or export the SQLite file as an artifact on failure and import it on the next
   `/review` for the same head SHA. Prefer an artifact: `pi-review.yml` runs on `pull_request_target`, where
   `actions/cache` saves may be read-only. Artifacts on a public repo are readable by any signed-in user.
2. **The 20 minute job timeout still kills everything.** Durability helps only if the next job can see the state
   (gap 1). `review.sh` sets no deadline of its own; one shorter than the job would leave time to save state.
3. **Triage (`triage.mjs`) and the Jev call are not durable.** They are cheap and idempotent, so they re-run.
4. **No visibility.** The transcript is in SQLite but not surfaced. Exporting the transcript next to `review.md`
   would let a PR comment link to what pi read. `Conversation.entries()` pages the committed entries. Run the key
   substring check over anything exported, and keep `verdict.mjs`'s footer regex and `triage.mjs`'s `<summary>` scan
   passing.
5. **Tools are wrapped from pi-coding-agent.** `read`, `grep`, `find` and `ls` come from
   `@earendil-works/pi-coding-agent` and are wrapped as replay-safe pi-durable tools. pi-durable ships only
   `read`/`write`/`edit`/`bash`; if it gains read-only `grep`/`find`/`ls`, drop the pi-coding-agent dependency.
6. **Evals.** `mergeEvals` gives each run its own `REVIEW_KEY`. Nothing yet checks that a resumed run's answer
   matches an uninterrupted one; a faux-provider test of `review.mjs` that kills and resumes would pin that down.
   pi-ai's faux provider (`@earendil-works/pi-ai/providers/faux`) can script the replies. It needs `pi/node_modules`,
   so it runs in the `pi` container, not the `test` check.

## Ideas that pi-durable enables

- An `onYield` review task that checks the reply matches the rubric's format (or `verdict.mjs`'s JSON shape) and
  sends pi back once, instead of failing the run.
- Fold triage into the same conversation as a second turn, so Jev's inputs share the transcript.
