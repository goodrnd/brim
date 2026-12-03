# Brim

Brim is a tool for making all kinds of things. Start with an idea, shape it, and turn it into something you can make.

The current prototype focuses on 3D-printable objects: describe a part, refine its shape, and export files for printing—all in your browser.

Until further notice, the main target printer is the **Bambu Lab X2D**. Build, test and slice for it first.

## Getting started

```sh
npm install
npm run dev
```

Open the local URL printed by Vite.

Without Node installed: `dagger call dev up --ports 5173:5173` serves the app with the printer simulator beside it.

## Make something

1. **Design:** describe a part, pick a Gridfinity bin or baseplate by the unit, or import an existing STL, 3MF or OBJ file.
2. **Refine:** ask for changes like “make it taller,” “thicker walls,” or “scale to 80%.” Preview the result in 3D and undo changes as needed.
3. **Print files:** export an STL, or choose a printer and material, slice the model, inspect its layers, and download G-code.

Try:

- `twisted vase 120 tall, 70 wide, 2mm walls, 12 ribs`
- `gear with 24 teeth, 50mm diameter, 6mm thick, 5mm hole`
- `box 80 x 50 x 30 with 2mm walls and 6mm corners`

Dimensions default to millimeters; centimeters and inches also work.

## Development

An npm workspace:

- `apps/web`: the React app.
- `apps/daemon` (`@brim/daemon`): the Brim daemon, the process that keeps the storage and talks to printers. `api.ts` is everything under `/api`; `main.ts` serves it with the built web app. `npm run dev` mounts the same API on the Vite dev server. Node only.
- `packages/core` (`@brim/core`): geometry (Gridfinity bins and baseplates too), ops, intent and slicer. Pure TypeScript, runs in the browser and Node.
- `packages/printer` (`@brim/printer`): Brim's connection to Bambu printers. It runs [bambu-printer-mcp](https://github.com/DMontgomery40/bambu-printer-mcp) as a child process and calls its tools: discover, slice, print, progress, filaments, pause, resume, cancel. `api.ts` is the daemon's `/api/printers` (discover, connect, live status). Node only.
- `packages/store` (`@brim/store`): the daemon's storage. A SQLite database through [Kysely](https://kysely.dev) on Node's built-in `node:sqlite` holds parts, projects, notes, jobs, profiles and filaments; a local bucket holds file bytes and mesh triangles, named by sha256. Both live in `.brim/` at the repo root (`BRIM_DATA` overrides; delete it to start over). `api.ts` is the daemon's `/api/state`, `/api/blobs`, `/api/files` and `/api/filaments`; the last reads the Bambu Lab EU shop's pages (`bambu.ts`) for the filament catalog, only once a person loads it. The web app saves only the items it changed, so two tabs or devices editing different items keep both edits. Node only.
- `apps/simulator` (`@brim/simulator`): a simulated Bambu printer, for developing without hardware (see below).

Brim's areas (Projects, Library, Design, Jobs, Printers, Inventory), what each has built and planned, and the vocabulary are in [docs/domain.md](docs/domain.md). Run the commands below from the repo root.

Built with React, TypeScript, Vite, Three.js, and Elanor UI components. Model generation and slicing run locally in the browser.

### AI prompts (optional)

With a key in the repo-root `.env` (see `.env.sample`), the daemon sends each prompt to an LLM through [pi-ai](https://www.npmjs.com/package/@earendil-works/pi-ai). The LLM returns a typed `Spec` or an `Op[]` edit list, never mesh data, and the resolved ops are shown in the history. The default model is `opencode-go/deepseek-v4.1-flash` (`OPENCODE_API_KEY`). Set `BRIM_MODEL=provider/model-id` to use any pi-ai provider, with that provider's usual key variable. Without a key, or when a call fails, Brim uses the built-in rule-based parser. With the [1Password CLI](https://developer.1password.com/docs/cli/), `npm run dev:op` reads the key from the references in `.env.op` instead, so no `.env` is needed.

```sh
npm run record -w packages/core   # re-run the paraphrase set against the real LLM and save replies for npm test
```

```sh
npm test         # Run self-checks
npm run build    # Type-check and build for production
npm run preview  # Serve the production build locally
npm run daemon   # Serve the production build and the API, see below
```

### Daemon

`npm run build && npm run daemon` runs Brim as one process on `http://127.0.0.1:2746`: the built web app, the storage and the printer connections. Run it on a machine that shares a network with your printers. It reads the repo-root `.env` and keeps its data in `.brim/`, the same as `npm run dev`.

| Variable     | Default     | Meaning                                                              |
| ------------ | ----------- | -------------------------------------------------------------------- |
| `BRIM_PORT`  | `2746`      | Port to listen on.                                                   |
| `BRIM_HOST`  | `127.0.0.1` | Address to listen on.                                                |
| `BRIM_HOSTS` | none        | Extra names a browser may reach Brim by, comma-separated. See below. |

The API answers only pages that Brim served itself, and only when the browser reached it as `localhost`, by IP address, or by a name in `BRIM_HOSTS`. Sign-in is still a mock, so anyone who can reach the port can use Brim: keep the daemon on `127.0.0.1` and put access control in front of it.

To use Brim away from home, [Tailscale Serve](https://tailscale.com/kb/1312/serve) can give the daemon an HTTPS address that only your tailnet reaches. This path is not tested yet:

```sh
BRIM_HOSTS=<machine>.<tailnet>.ts.net npm run daemon
tailscale serve --bg 2746
```

### Checks

Pull requests run [Dagger](https://dagger.io) checks on Dagger Cloud: lint, format, test, end-to-end, sim and build, the npm scripts above in a pinned Node container (`.dagger/modules/brim-dev`). To run them locally you need the Dagger CLI v1.0.0-beta.28 (the version the module is tested with) and a container runtime such as Docker or OrbStack.

```sh
dagger check                            # Run every check Dagger Cloud runs
dagger check --check lint               # Run one check
dagger check -i                         # Open a shell in the container when a check fails
dagger cloud checks rerun               # Re-run this commit's checks on Dagger Cloud, e.g. after a flake
dagger call dist export --path apps/web/dist  # Build the web app and copy it out
dagger lock update                      # Refresh dagger.lock's pinned images (commit it)
```

### PR review

GitHub Actions runs `dagger call review` for a new, reopened or ready-for-review non-draft PR from this repo. An owner, member or collaborator can comment `/review` to run it again, including on a fork PR. Each run posts its own comment, so the reviews of earlier commits stay on the PR. The reviewer reads the base branch's [rubric](.github/pi-review/RUBRIC.md), the diff since the merge base, and the committed files at the PR head. It is opt-in locally, not part of `dagger check`.

With write access, choose **Actions → pi review → Run workflow**, leave the default branch selected, and enter the PR number. From the CLI: `gh workflow run pi-review.yml -f pr_number=123`.

To get the Markdown without posting to GitHub, run from a trusted checkout (the Dagger module itself executes with the key). Point the refs at a regular local clone with both commits:

```sh
# Set OPENCODE_API_KEY in the environment first.
dagger call review --base '.#origin/main' --head '.#HEAD' --api-key env://OPENCODE_API_KEY contents
```

Use `--model` locally or the `PI_REVIEW_MODEL` repository variable in Actions to override `opencode-go/deepseek-v4.1-flash`.

**Durable runs:** Pi runs on [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable) (`.dagger/modules/brim-dev/pi/review.mjs`) for both the review and the merge check. Every model turn and tool call is committed to SQLite in the `brim-pi-review-state` cache volume before it counts. A run cut off by a crash or a failed request resumes from its last step: `review.sh` retries twice, and the last attempt starts over. Its tools read only `/src` and `/review`, so saved tool results cannot hold the key from `/proc`. The saved run is keyed by the pi-durable version, model, prompt, attachments and diff, so a new commit never resumes an old run. It is deleted once answered, and any left unfinished for a day are deleted on the next run.

**Optional Jev triage:** Set the Actions secret `TYPESAFE_API_KEY` (locally, add `--typesafe-key env://TYPESAFE_API_KEY` to the Dagger call). Pi drafts short alternatives for each numbered finding. A separate container sends the review, alternatives, diff and cited source excerpts to TypeSafe's `jev-latest` for a second opinion. Enable it only for code you can share with TypeSafe.

The review comment has a **Recommended actions** section above a separate **Review** section. It holds a table with one row per finding: **Fix now**, **Human call**, **Defer** or **Dismiss**, Jev's probability and the reason. Below the table, collapsed blocks show every drafted option per finding and the decision rules. No majority for a choice means a human call. No findings means no Jev request. If the key is missing, evidence is too large, or triage fails, the original review is posted as **Untriaged**. Triage never edits code or gates a merge.

### PR merge check

An owner, member or collaborator comments `/mergeable` on a PR and gets a comment recommending **merge**, **merge with comment** or **needs improvement**. It is advice: it sets no status and blocks nothing. `/mergeable strict` makes the minor items block too.

Code decides the verdict (`.dagger/modules/brim-dev/verdict.mjs`); the model only judges each earlier finding and each claim:

- **Needs improvement:** checks are not green, the head commit has no pi review, the `## Evidence` section of the PR body has no screenshot or video, a P0 or P1 finding is still open, or a claim in the Evidence section is not shown in the frames.
- **Merge with comment:** only P2 or P3 findings, questions, or a P0 or P1 that a person waived in a comment remain. They are listed in the comment.
- **Merge:** nothing is open and every claim is shown.

Evidence is the GitHub uploads and links to this repo's files under `## Evidence`, at most six. A video is read as six frames spread over its length.

To run it without posting, save the PR and call the same function. The refs can be a local clone or a URL:

```sh
bash .dagger/modules/brim-dev/collect.sh 123 /tmp/pr-123   # needs gh, jq and curl
dagger call merge-check --base '.#origin/main' --head '.#refs/pull/123/head' --dossier /tmp/pr-123 \
  --api-key env://OPENCODE_API_KEY export --path /tmp/pr-123-verdict
```

**Evals:** `.dagger/modules/brim-dev/merge-cases` holds saved PRs, each with the verdict we would give in `expected.json`. After changing `merge-prompt.md`, `verdict.mjs` or the model, run them and compare:

```sh
dagger call merge-evals --api-key env://OPENCODE_API_KEY --runs 3
```

To add a case, run `collect.sh <pr> .dagger/modules/brim-dev/merge-cases/pr-<pr>` write its `expected.json` and run `npm run fmt`. The saved PR keeps its commits by SHA, so its repository must stay reachable.

### Printer simulator

`npm run simulator` starts a simulated Bambu X2D with an AMS 2 Pro on this machine's real Bambu ports: MQTT over TLS (8883), implicit FTPS (990, its storage is a temp dir) and a P1-style camera (6000). It prints the bambu-printer-mcp settings that drive it. `BAMBU_MODEL=p1s` simulates a P1S instead.

The X2D reports two nozzles, one external spool per nozzle, a four-slot AMS 2 Pro with drying, and its cancel state. A job heats up, then runs `PREPARE` → `RUNNING` → `FINISH`, with pause, resume and stop. Jobs take `SIM_JOB_SECONDS` (default 120). It does not run the G-code, simulate AMS loading or errors, or serve the RTSP camera that X1, P2S, H2 and X2D printers use.

bambu-printer-mcp sends X2D prints and controls through Bambu's closed networking plug-in. For the simulator, `BAMBU_NATIVE_HELPER` points it at `apps/simulator/bin/native-helper`, a stand-in that hands the job to the simulator. On Linux the MCP also requires Bambu's plug-in and certificates to exist, so it is pointed at the empty files in `apps/simulator/bin/plugin`; they are deliberate stand-ins, not truncated downloads, and a real plug-in does not belong there. That tests Brim and the MCP's own checks, not Bambu's transport.

The simulator also announces itself on the LAN the way a real printer does (SSDP on UDP 2021, from this machine's LAN address; `SIM_SSDP=0` turns that off). So in `npm run dev`, Settings → **Find printers** lists it; connect with access code `12345678` to see its live status and AMS spools. Real Bambu printers show up the same way; their access code is on the printer's screen. Brim keeps the code in the daemon's memory only, so after a restart you connect again. Bambu Studio holds UDP 2021 while it runs, so close it to discover.

`npm run test:e2e` runs that path end to end without a browser: it starts the simulator and the dev server, discovers the printer, connects (a wrong code is refused) and reads its status. It needs the ports above plus UDP 2021 free and a private LAN address; `npm test` leaves it out. The same command also runs the storage tests, which drive the web app in Chromium against a dev server with a temporary `BRIM_DATA`: parts (imported meshes too), projects, notes and files survive a reload, a Gridfinity bin becomes a part, and the filament catalog loads from saved shop pages and keeps the spools on hand. Install the browser once with `npx playwright install chromium-headless-shell`.

`npm run test:sim` slices a cube with Bambu Studio and prints it on the simulated X2D through bambu-printer-mcp. It needs Bambu Studio and the ports above free, so stop `npm run simulator` first; `npm test` leaves it out.

`dagger check` runs all of it in containers with every dependency: lint, format, `npm test`, the build, `test:e2e` with Chromium, and `test:sim` (the `sim` check) with Bambu Studio's Linux CLI on linux/amd64, emulated on Apple silicon. `dagger check --check sim` runs one.

## Prototype limits

Without an LLM key, descriptions are interpreted by a rule-based parser. Supported shapes and edits are limited; imported meshes support scale, stretch, flip, and rotation edits.

The built-in slicer is experimental. Review generated G-code and verify printer settings before running it on hardware. Export STL to use your usual slicer instead.
