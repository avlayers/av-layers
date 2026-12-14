# Development

Run commands from the repository root. See [deployments](status.md) for live
applications and [architecture](architecture.md#workspace-map) for package layout.

## Setup

Use the pnpm version in [package.json](../package.json):

```sh
pnpm install
pnpm tools:pmtiles
```

pnpm installs the pinned Node runtime locally. `pnpm tools:pmtiles` installs
the PMTiles CLI in the current worktree's `.tools/` for archive tests. For
offline setup, run `pnpm install --offline` with a populated store and copy
`.tools/pmtiles` from a prepared worktree on the same machine. Use the version
pinned in [pmtiles.json](../apps/batch/pmtiles.json).

## Start the sample-data map

```sh
pnpm dev
```

Generates a small synthetic forecast under `output/offline-fixture`, seeds local
R2 state in `.wrangler/fixture-state`, and starts the local API (`http://127.0.0.1:8787`)
and MapLibre preview. Open `/docs` on the API port for interactive OpenAPI docs.
On the first frame at latitude `40`, longitude `-100`, `precip-rate` is
`2.75 mm/h`.

Use `pnpm dev --generate-only` to write fixture files without starting servers,
or `pnpm dev --seed-only` to seed `.wrangler/fixture-state` and exit.

## Build a real forecast

Build the configured GFS forecast with a pinned catalog and complete
[local terrain store](../apps/batch/src/terrain/README.md#import-a-dataset):

```sh
pnpm forecast --model gfs --out output --cache-dir .cache/gfs \
  --terrain-catalog-ref output/terrain-catalog-ref.json --terrain-store-dir .cache/terrain
```

For ICON-EU:

```sh
pnpm capacity --model icon-eu
pnpm input:proof --model icon-eu --cache-dir .cache/icon-eu
pnpm forecast --model icon-eu --out output --cache-dir .cache/icon-eu \
  --terrain-catalog-ref output/terrain-catalog-ref.json --terrain-store-dir .cache/terrain
```

`capacity` reports configured whole-domain sparse storage and working-set
admission. `input:proof`
downloads and validates one frame; repeat `--hour N` to check those configured
hours instead, each against its own source interval. `--cycle YYYY-MM-DDTHH:00:00Z` selects a
configured UTC cycle; otherwise providers discover the latest complete run
automatically. See the [CLI reference](reference.md#batch-cli) for all flags.

To view a completed build locally:

```sh
pnpm sample-preview --manifest output/builds/MODEL/BUILD_ID/manifest.json
```

This validates the build, seeds local Wrangler storage, and starts the API and
preview server.

### WRF Zarr

Read a committed `av-wrf` store with an explicit UTC cycle. The source directory
contains `upstream/`; terrain uses the same pinned catalog as other forecasts.
The public `av-wrf` product uses the current pilot configuration. Its upstream
model ID, grid, coverage and forecast window live in [models.json](../packages/contracts/config/models.json).
`wrf-va-1km` is the northern Virginia 1 km product and publishes on a 12Z cycle,
for example `2026-11-17T12:00:00Z`.
`wrf-nz-alps-1p5km` is the central Southern Alps 1.5 km product, forced by ICON
global, with 48 hourly leads from a 12Z cycle.

```sh
pnpm input:proof --model av-wrf --cycle 2026-11-13T00:00:00Z \
  --source-store-dir ../av-wrf/output/forecast-20261113/store
pnpm forecast --model av-wrf --cycle 2026-11-13T00:00:00Z \
  --source-store-dir ../av-wrf/output/forecast-20261113/store --out output/wrf-preview \
  --terrain-catalog-ref output/terrain-catalog-ref.json --terrain-store-dir .cache/terrain
pnpm sample-preview --manifest output/wrf-preview/builds/av-wrf/BUILD_ID/manifest.json
```

Runs of `.github/workflows/forecast.yml` enable sparse numeric wind
(`AV_NUMERIC_WIND=true`) by default: av-clock's `workflow_dispatch` (`model`,
`cycle`) and av-wrf's `repository_dispatch` both get it; pass `wind-data: false`
on a manual `workflow_dispatch` to skip wind. For local CLI
builds, set `AV_NUMERIC_WIND=true` on `pnpm forecast` to emit numeric wind
chunks.

Preview opens on the configured extent and serves native weather profiles plus
terrain-derived lift. The [adapter](../apps/batch/src/wrf-zarr/README.md)
verifies producer receipts and preserves model-level pressures and Earth-relative
winds. Omit `--source-store-dir` to read private R2. WRF arrives by
external cycle event, so a manual `all` run leaves it out.

### Terrain refinement

Save the terrain import's catalog reference as `output/terrain-catalog-ref.json`.
The local store must contain the referenced catalog, pinned inventory snapshot
and DEM assets. Omit `--terrain-store-dir` to use R2 with the
[terrain credentials](../apps/batch/src/terrain/README.md#import-a-dataset).
The configured whole-domain lift grids require the catalog to pass validation
before weather acquisition starts.

## Tests and builds

```sh
pnpm test
pnpm test:integration
pnpm smoke:wind --fixture
pnpm verify
```

`pnpm test` runs the unit project. `pnpm test:integration` runs tests that
start local workerd, package PMTiles, or run the slowest build scenarios. Either
command accepts a path filter. `pnpm smoke:wind --fixture` generates an offline
numeric-wind build, boots local API and preview servers, and runs the headless
Chromium smoke suite across trails, barbs, heights, units, time changes, and
mobile/desktop viewports (`pnpm smoke:wind --url http://127.0.0.1:5173` targets
an already-running preview). `pnpm smoke:packs` builds the preview against the
same fixture and checks offline packs in Chromium: no service worker without
a pack, a framed area downloads, its forecast draws with the network cut, a
warm reload is no slower with a pack held, and the `/sw-off.json` kill switch
deletes everything stored. `pnpm smoke:phone` opens the same fixture at a phone's
size, touch and time zone: the readout states the linked time, an hour whose reads
fail on the network holds the hour before as unavailable and loads once the
browser is back online, and the route planner's download menu fits the screen.
`pnpm pack:size --bbox west,south,east,north`
measures what a pack of that box takes per model against the production API.

`pnpm verify` checks the PMTiles version before lint, workflow lint, typecheck, both test projects,
`docs:check`, and app builds; workflow lint installs the pinned
[actionlint](../scripts/actionlint.json) into `.tools/`. CI also runs `pnpm smoke:wind --fixture`, `pnpm smoke:packs` and `pnpm smoke:phone`. After changing API schemas, product configs, or
CLI flags, regenerate the reference docs:

```sh
pnpm docs:generate
pnpm docs:check
```

## Troubleshooting

- **Missing PMTiles binary:** complete [worktree setup](#setup).
- **Port in use:** pass `--port 8788` to `pnpm dev` or `pnpm sample-preview`.
- **Expired local build:** rerun `pnpm dev` or `pnpm forecast`.
- **Corrupt local state:** stop the servers and remove `output/offline-fixture`
  and `.wrangler/fixture-state`.
- **Regenerate coverage masks:** install `uv` and run `pnpm masks:build`.
