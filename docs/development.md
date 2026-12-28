# Development

Run the app on sample data, build a real forecast, check a change. All commands run from the
repository root.

## Setup

```sh
pnpm install
pnpm exec playwright install chromium    # for browser checks on a machine without Chrome
```

[package.json](../package.json) pins Node and pnpm. Masks, terrain and ridge tiles also need
[uv](https://docs.astral.sh/uv/).

## Start the sample-data map

```sh
pnpm dev
```

It builds a synthetic forecast, seeds a local R2 with it, and starts v1 and the API at
`http://127.0.0.1:8787` (Swagger UI at `/docs`). [v2](../apps/web/README.md) has its own dev
server on the same API.

`--reseed` replaces the stored forecast and `--port` moves the API. If the local state is
broken, stop the servers and delete `output/offline-fixture` and `.wrangler/fixture-state`.

## Build a real forecast

[Import terrain](../apps/batch/src/terrain/README.md#import-a-dataset) once, then:

```sh
AV_NUMERIC_WIND=true pnpm forecast --model gfs --out output --cache-dir .cache/gfs \
  --terrain-catalog-ref output/terrain-catalog-ref.json --terrain-store-dir .cache/terrain
pnpm sample-preview --manifest output/builds/gfs/BUILD_ID/manifest.json
```

The map needs `AV_NUMERIC_WIND=true`, which hosted builds always set. Without
`--terrain-store-dir`, terrain comes from R2. [`--cycle`](reference.md#batch-cli) picks a run.

Before a long build, estimate its storage and memory, or fetch and check a single frame:

```sh
pnpm capacity --model icon-eu
pnpm input:proof --model icon-eu --cache-dir .cache/icon-eu
```

A WRF model reads the store of an av-wrf run:

```sh
pnpm input:proof --model av-wrf --cycle 2026-11-13T00:00:00Z \
  --source-store-dir ../av-wrf/output/forecast-20261113/store
```

Without `--source-store-dir`, it reads the [published runs](../apps/batch/src/wrf-zarr/README.md).

## Tests and builds

| Command | Checks |
| --- | --- |
| `pnpm verify` | Lint, types, unused code, generated docs, builds, unit and integration tests |
| `pnpm verify:web` | v2 alone: its build, tests and browser checks |
| `pnpm test` | Unit tests. Takes path filters. `pnpm test:web` runs those of v2 |
| `pnpm test:integration` | The API in a local `workerd`, and slow builds |
| `pnpm smoke:wind --fixture` | Trails, barbs, heights and units on the map |
| `pnpm smoke:lift-map` | Lift colours on the GPU and the CPU |
| `pnpm smoke:packs` | Offline areas, an update of the app, and the kill switch of the service worker |
| `pnpm smoke:resume` | An hour that failed offline loads when the phone is back online |
| `pnpm smoke:web` | [Both web apps](swap.md) in one site, the swap, and the way back |
| `pnpm smoke:screens` | Every screen of v2 at four sizes: errors, buttons out of reach |
| `pnpm live:web` | v2 on production's forecasts in several regions: missing launches, verdicts or data |
| `pnpm live:marks` | v2 gives a launch the same verdict and wind on the map as on its page |
| `API_BASE_URL=https://… pnpm health` | A live API against the models' thresholds |

`pnpm format` fixes formatting. `pnpm docs:generate` rewrites the [reference](reference.md)
after a change to an API schema, a model or a CLI option.

CI runs these for a pull request, with the [scrub benchmark](preview-performance.md) and the
Python tests. The checks of v2 [hold nothing up](swap.md) while v1 is in front.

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
