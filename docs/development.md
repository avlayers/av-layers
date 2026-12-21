# Development

Local setup, fixture preview, real forecast builds, test suites, and
troubleshooting. Run all commands from the repository root.

## Setup

Use the pnpm version pinned in [package.json](../package.json):

```sh
pnpm install
```

pnpm downloads the pinned Node runtime locally. With a warm store, use
`pnpm install --offline`.

## Start the sample-data map

```sh
pnpm dev
```

Generates a synthetic forecast under `output/offline-fixture`, seeds local R2 in
`.wrangler/fixture-state`, and starts the local API (`http://127.0.0.1:8787`,
Swagger UI at `/docs`) and MapLibre preview. On frame 1 at `(40, -100)`,
`precip-rate` is `2.75 mm/h`.

Flags: `--generate-only` writes fixture files and exits; `--seed-only` seeds
`.wrangler/fixture-state` and exits.

## Build a real forecast

Build GFS or ICON-EU with a pinned terrain catalog and local
[terrain store](../apps/batch/src/terrain/README.md#import-a-dataset):

```sh
AV_NUMERIC_WIND=true pnpm forecast --model gfs --out output --cache-dir .cache/gfs \
  --terrain-catalog-ref output/terrain-catalog-ref.json --terrain-store-dir .cache/terrain

pnpm capacity --model icon-eu
pnpm input:proof --model icon-eu --cache-dir .cache/icon-eu
AV_NUMERIC_WIND=true pnpm forecast --model icon-eu --out output --cache-dir .cache/icon-eu \
  --terrain-catalog-ref output/terrain-catalog-ref.json --terrain-store-dir .cache/terrain
```

- `pnpm capacity`: estimates sparse storage and working-set memory with numeric
  wind enabled (`AV_NUMERIC_WIND=false` omits it). For live R2 usage, run the
  maintenance `report` action ([operations](operations.md#roll-back-or-clean-up)).
- `pnpm input:proof`: downloads and validates one frame (pass `--hour N`
  repeatedly for specific hours).
- `--cycle YYYY-MM-DDTHH:00:00Z`: selects a specific UTC run; omitting it
  discovers the latest complete cycle. See [CLI reference](reference.md#batch-cli).
- `AV_NUMERIC_WIND=true` is required for local map rendering because lift raster
  tiles are retired (hosted builds always enable it).

Preview a completed local build:

```sh
pnpm sample-preview --manifest output/builds/MODEL/BUILD_ID/manifest.json
```

### WRF Zarr

Read a committed `av-wrf` store (`upstream/` directory) with an explicit UTC
cycle. Product geometry and leads (`av-wrf`, `wrf-va-1km`, `wrf-nz-alps-1p5km`)
live in [models.json](../packages/contracts/config/models.json).

```sh
pnpm input:proof --model av-wrf --cycle 2026-11-13T00:00:00Z \
  --source-store-dir ../av-wrf/output/forecast-20261113/store
AV_NUMERIC_WIND=true pnpm forecast --model av-wrf --cycle 2026-11-13T00:00:00Z \
  --source-store-dir ../av-wrf/output/forecast-20261113/store --out output/wrf-preview \
  --terrain-catalog-ref output/terrain-catalog-ref.json --terrain-store-dir .cache/terrain
pnpm sample-preview --manifest output/wrf-preview/builds/av-wrf/BUILD_ID/manifest.json
```

Omit `--source-store-dir` to read private R2. See the
[WRF Zarr adapter](../apps/batch/src/wrf-zarr/README.md) for receipt rules.

### Terrain refinement

Save the terrain import catalog reference to `output/terrain-catalog-ref.json`.
The local store must contain the referenced catalog, inventory snapshot, and DEM
assets; omit `--terrain-store-dir` to read R2 with
[terrain credentials](../apps/batch/src/terrain/README.md#import-a-dataset).

## Tests and builds

```sh
pnpm test
pnpm test:integration
pnpm smoke:resume --wind
pnpm smoke:lift-map
pnpm smoke:packs
pnpm verify
```

- `pnpm test`: unit tests (accepts path filters).
- `pnpm test:integration`: local `workerd` and slow build scenarios.
- `pnpm smoke:wind --fixture`: headless Chromium checks across trails, barbs,
  heights, units, time changes, and mobile/desktop viewports (`--url
  http://127.0.0.1:5173` targets a running server).
- `pnpm smoke:lift-map`: browser check verifying GPU/CPU lift-map colouring.
- `pnpm smoke:packs`: builds preview against the fixture and verifies offline
  packs, offline rendering, warm-reload parity, and `/sw-off.json` kill switch.
- `pnpm smoke:resume`: on the fixture at phone size, an hour whose reads fail
  offline shows as unavailable, then loads once the browser is back online.
  CI adds `--wind` to reuse the browser and fixture across both checks.
- `pnpm pack:size --bbox west,south,east,north`: measures production pack size
  per model.
- `pnpm health` / `pnpm windgram:example`: runs the live API health probe /
  generates a Windgram example SVG.
- `pnpm verify:ci`: lint, workflow lint (pinned
  [actionlint](../scripts/actionlint.json) in `.tools/`), typecheck, `knip`,
  `docs:check`, builds, unit tests, and `git diff --check`. `pnpm verify` runs
  unit and integration tests in one worker pool alongside the static checks and builds.

Write tests so markup, styling, and copy can change without test edits:

- Assert behaviour through data, roles, and values. Leave markup, class names,
  CSS text, copy, and config literals out of assertions.
- Use one shared fake per seam, kept in `tests/` and imported as
  `~tests/<file>.js` from any workspace, so moving a test needs no import edits.
- Cover one representative per grid kind or upstream protocol.
- Drive retries and timeouts with fake clocks. For in-memory fakes on real
  clocks, use [waitFor](../tests/wait-for.ts).

For structural changes, compare against a checkout of `main`:

- `pnpm api-golden --baseline ../main`: checks every API route.
- `pnpm visual-check --baseline ../main --out output/visual`: compares map
  screenshots across all themes.
- `pnpm preview:screens`: compares preview chrome states against `origin/main`
  pixel for pixel.

After editing API schemas, product configs, or CLI flags, regenerate reference
docs:

```sh
pnpm docs:generate
pnpm docs:check
```

## Troubleshooting

- **Port in use**: pass `--port 8788` to `pnpm dev` or `pnpm sample-preview`.
- **Expired local build**: rerun `pnpm dev` or `pnpm forecast`.
- **Corrupt local state**: stop servers and delete `output/offline-fixture` and
  `.wrangler/fixture-state`.
- **Regenerate coverage masks**: install `uv` and run `pnpm masks:build`.
