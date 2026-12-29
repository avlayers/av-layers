# Development

Local setup, fixture preview, real forecast builds, test suites, and
troubleshooting. Run all commands from the repository root.

## Setup

Use the Node and pnpm versions in [package.json](../package.json).

```sh
pnpm install --frozen-lockfile
```

pnpm downloads the pinned Node runtime for scripts. With a warm store, use
`pnpm install --offline`. Browser checks use Chromium or Chrome. Install
Chromium with `pnpm exec playwright install chromium` if needed.

## Start the sample-data map

```sh
pnpm dev
```

Generates a synthetic forecast under `output/offline-fixture`, seeds local R2 in
`.wrangler/fixture-state`, and starts the local API (`http://127.0.0.1:8787`,
Swagger UI at `/docs`) and MapLibre preview. On frame 1 at `(40, -100)`,
`precip-rate` is `2.75 mm/h`. The preview is v1; [v2](../apps/web/README.md) has
its own dev server, which reads the same local API.

`--generate-only` stops after writing the fixture. `--seed-only` also seeds
Wrangler. Pass `--reseed` to replace a previously seeded build.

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
pnpm smoke:web
pnpm smoke:screens
pnpm verify
```

- `pnpm test`: unit tests (accepts path filters). `pnpm test:web` runs those of
  v2 only.
- `pnpm test:integration`: local `workerd` and slow build scenarios. The Alpine
  comparison of v2 with v1 runs in `pnpm verify:web`.
- `pnpm smoke:wind --fixture`: headless Chromium checks across trails, barbs,
  heights, units, time changes, and mobile/desktop viewports (`--url
  http://127.0.0.1:5173` targets a running server).
- `pnpm smoke:lift-map`: browser check verifying GPU/CPU lift-map colouring.
- `pnpm smoke:packs`: builds preview against the fixture and verifies offline
  packs, offline rendering, worker updates and the `/sw-off.json` kill switch.
  It reports warm reload times.
- `pnpm smoke:web`: builds [both web apps](swap.md) into one site with an
  invented Alpine forecast, opens the same link in both, then checks the swap
  and the way back on a phone that has the app installed.
- `pnpm live:web`: opens v2 with the forecast of production in several regions and
  fails for a map without launches, a launch without a verdict, or a week or page
  without data (`--place` for one region). It and `live:marks` open the site of
  `pnpm build:site`, built with production's `AV_API_BASE`, or a running one with
  `--url`.
- `pnpm live:marks`: compares launches on the map of v2 with their pages, with
  the forecast of the API in `AV_API_BASE`. Fails if verdict or wind differ.
  [web-live.yml](../.github/workflows/web-live.yml) runs both on Stubai for
  routine PRs. Changes to the web apps, API, shared packages, dependencies or
  live checks run every region and `speed:web`, as do nightly and manual runs.
- `pnpm smoke:screens`: opens every screen of v2 with the sample week on four
  screen sizes. It fails on an error or a button that is out of reach.
- `pnpm smoke:resume`: on the fixture at phone size, an hour whose reads fail
  offline shows as unavailable, then loads once the browser is back online.
  CI adds `--wind` to reuse the browser and fixture across both checks.
- `pnpm pack:size --bbox west,south,east,north`: samples production map data
  and estimates full-run bytes per model. See [pack sizes](preview-performance.md#offline-packs).
- `API_BASE_URL=https://… pnpm health`: probes a live API (`MODEL=all` for every
  monitored model).
- `pnpm windgram:example <id> <model> <YYYY-MM-DD> --lat=<lat> --lon=<lon>`: saves
  a day of a live forecast as a JSON gallery fixture; list it in
  [real.ts](../packages/windgram/src/fixtures/real.ts).
- `pnpm format`: formats v2 and its packages with Prettier
  ([.prettierignore](../.prettierignore) lists the files). `pnpm lint` checks it.
- `pnpm verify:ci`: lint, workflow lint (pinned
  [actionlint](../scripts/actionlint.json) in `.tools/`), typecheck, `knip`,
  `docs:check`, builds, unit tests except those of v2, and `git diff --check`.
  `pnpm verify` runs all unit and integration tests in one Vitest invocation
  alongside the static checks and builds, v2 included.
- `pnpm verify:web`: builds and tests v2, then runs `smoke:screens` and
  `smoke:web`. [web.yml](../.github/workflows/web.yml) runs it for pull requests.
- [CI](../.github/workflows/ci.yml) runs integration tests, browser smokes,
  the scrub benchmark, airspace release checks and Python tests for masks,
  terrain and Ridge in addition to `pnpm verify:ci`.

Write tests so markup, styling, and copy can change without test edits:

- Assert behaviour through data, roles, and values. Leave markup, class names,
  CSS text, copy, and config literals out of assertions.
- Use one shared fake per seam, kept in `tests/` and imported as
  `~tests/<file>.js` from any workspace, so moving a test needs no import edits.
- Cover one representative per grid kind or upstream protocol.
- Drive retries and timeouts with fake clocks. For in-memory fakes on real
  clocks, use [waitFor](../tests/wait-for.ts).

For structural changes, compare against a checkout of `main`:

- `pnpm api-golden --baseline ../main` compares status, body and cache headers
  for the [fixture requests](../scripts/api-golden.ts).
- `pnpm visual-check --baseline ../main --out output/visual`: compares map
  screenshots across all themes.
- `pnpm preview:screens` compares controls and sheets at desktop and phone
  sizes against the merge base of `HEAD` and `origin/main`, and fails on touch
  targets under 44 px.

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
- **Regenerate coverage masks**: install `uv` and run both mask commands in
  [Configure a model](extensions.md#configure-a-model).
