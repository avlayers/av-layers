# Development

Run the app on sample data, build a real forecast, check a change. All commands run from the
repository root.

## Setup

```sh
pnpm install
pnpm exec playwright install chromium
```

The second is for browser checks on a machine without Chrome. To paste commands with their
`#` comments into zsh, run `setopt interactive_comments` first.

[package.json](../package.json) pins Node and pnpm. Masks, terrain and ridge tiles also need
[uv](https://docs.astral.sh/uv/).

## Start the sample-data map

```sh
pnpm dev
```

It builds a synthetic forecast, seeds a local R2 with it, and starts the API at
`http://127.0.0.1:8787` (Swagger UI at `/docs`) and v1 at the address that Vite prints.
[v2](../apps/web/README.md) has its own dev server on the same API.

`--reseed` replaces the stored forecast and `--port` moves the API. If the local state is
broken, stop the servers and delete `output/offline-fixture` and `.wrangler/fixture-state`.

## Build a real forecast

[Import terrain](../apps/batch/src/terrain/README.md#import-a-dataset) once, with
`--store-dir .cache/terrain` on each command, and run
[`pnpm forecast`](../apps/batch/README.md). Then open the result:

```sh
pnpm sample-preview --manifest output/builds/gfs/BUILD_ID/manifest.json
```

Before a long build, estimate its storage and memory, or fetch and check a single frame:

```sh
pnpm capacity --model icon-eu
pnpm input:proof --model icon-eu --cache-dir .cache/icon-eu
```

A WRF model [reads the store of an av-wrf run](../apps/batch/src/wrf-zarr/README.md).

## Tests and builds

| Command | Checks |
| --- | --- |
| `pnpm verify` | Lint, types, unused code, generated docs, builds, unit and integration tests |
| `pnpm verify:web` | v2 alone: its build, tests and browser checks |
| `pnpm test` | Unit tests. Takes path filters. `pnpm test:web` runs those of v2; its page tests need it, because `vitest related` skips their setup |
| `pnpm test:integration` | The API in a local `workerd`, and slow builds |
| `pnpm smoke:wind --fixture` | Trails, barbs, heights and units on the map |
| `pnpm smoke:lift-map` | Lift colours on the GPU and the CPU |
| `pnpm smoke:packs` | Offline areas, an update of the app, and the kill switch of the service worker |
| `pnpm smoke:resume` | v1 touch targets, chart actions and recovering a failed hour when the phone reconnects |
| `pnpm smoke:web` | [Both web apps](swap.md) in one site, the swap, and the way back |
| `pnpm smoke:screens` | Every screen of v2 at four sizes: errors, buttons out of reach, axe findings (WCAG 2.1 A/AA) not yet filed in an issue. `AXE_PLANT=1` adds a button without a name, to show the axe check fails on it |
| `pnpm live:web` | v2 on the API that [`build:site`](swap.md#comparing) was given, in several regions: missing launches, verdicts or data |
| `AV_API_BASE=https://… pnpm live:marks` | Compares map and list launch calls against detailed launch pages, split by surface and inferred source with directional counts and masked vetoes |
| `API_BASE_URL=https://… MODEL=all pnpm health` | A live API against the thresholds of every monitored model. Without `MODEL`, GFS alone |

Workspace packages share script names (`dev`, `build`, `test`, `typecheck`); `pnpm typecheck`
runs every package's. A script runs one command or names other scripts; logic goes in a file in
`scripts/`, and size caps live in [`budgets.ts`](../budgets.ts)
([checked](../scripts/package-scripts.test.ts)).

`pnpm format` fixes formatting. `pnpm docs:generate` rewrites the [reference](reference.md)
after a change to an API schema, a model or a CLI option.

For a pull request CI runs all but `smoke:lift-map` and `health`, plus the Python
tests. The required `verify` check waits for static checks, both unit shards and
the v2 [web workflow](../.github/workflows/web.yml).
The `smoke` check waits for the Python tests and both `smoke:packs` groups.
Use `--group shell` for install and updates or `--group area` for downloads and
offline recovery. Without a group the command runs both.
`pnpm smoke:resume --wind --scrub` uses one forecast for wind, touch, recovery and
the full-quality [scrub benchmark](preview-performance.md) in a fresh page.

[Live checks](../.github/workflows/web-live.yml)
cover Stubai on routine PRs. Changes to the web apps, API, shared packages,
dependencies or live checks run every region and `speed:web`, as do nightly
and manual runs. A green `live:marks` run guarantees every checked place has
launches, every checked map, list and page hour has forecast data, list hours
are known whenever the page verdict is known, and exact (`inferred:page`) reads
match the page on verdict, primary reason, completeness and wind. Reduced
(`inferred:file` and `inferred:average`) differences and masked vetoes are
reported directionally in the summary.

For a change of structure, compare with a checkout of `main`:

```sh
pnpm api-golden --baseline ../main                          # status, body and cache headers
pnpm visual-check --baseline ../main --out output/visual    # the map in every theme
pnpm preview:screens                                        # controls and sheets, touch targets
```

### Writing tests

Markup, style and wording should be free to change without touching a test:

- Assert data, roles and values.
- Share one fake per seam, in `tests/`, imported as `~tests/…` from any workspace.
- Cover one representative per kind of grid or upstream protocol.
- Drive retries and timeouts with a fake clock. For in-memory fakes on a real clock, use
  `waitFor`.

## Merge queue

Use [the queue](https://github.com/avlayers/av-layers/queue/main) to land reviewed
PRs on `main`. Each push to `main` starts a [production deploy](operations.md).

1. For every PR that would land, including lower layers, confirm [review](review.md),
   merge authority, the reviewed head SHA and [dependencies](issues.md#parallel-work-in-av-layers).
   If a change alters the
   [producer recipe](../apps/batch/src/identity.ts), including the lockfile, check for
   [a publication awaiting resume](operations.md#resume-a-build). Hold the PR until
   it clears. Remove it from the queue if a hold appears.
2. Choose **Merge when ready** on GitHub. For a single PR you can also use
   `gh pr merge <number> --match-head-commit <reviewed-sha>`. For a
   [stack](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-stacked-pull-requests),
   select the highest ready layer. Every open layer below it goes with it.
3. [CI](../.github/workflows/ci.yml) runs `verify`, `smoke` and `integration` on the
   proposed merge with current `main` and earlier queue entries. Check the
   `merge_group` run if a PR drops out. Resolve conflicts or failures on the branch,
   recheck the diff, and requeue just the ready work. Leave unrelated entries running.
4. Confirm the merge. Check the deploy before unblocking live consumers.
