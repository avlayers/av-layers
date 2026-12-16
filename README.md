# AV Layers

Forecast maps, point samples, and atmospheric profiles for GFS, ICON-EU, ICON
(New Zealand), RRFS, HRDPS, and av-wrf. A batch pipeline builds immutable
forecast files in R2; a Cloudflare Worker serves them to the map app and API
clients.

Configured models live in [models.json](packages/contracts/config/models.json).
Whole-domain terrain columns derive MSL and AGL lift
([science](docs/science.md#terrain-columns)). Live apps and runs are listed in
[deployments](docs/status.md).

Coverage spans 55°S–65°N outside Russia, China, Antarctica, Greenland, and most
of Africa (GFS includes South Africa, Namibia, Botswana, Lesotho, eSwatini,
Zimbabwe, Kenya, Tanzania, Morocco, Western Sahara, and Tunisia).

## For pilots

Open [www.windmark.app](https://www.windmark.app) on phone or desktop; add it
to the home screen to keep offline areas. File forecast misses with the
[forecast form](https://github.com/avlayers/av-layers/issues/new?template=forecast.yml)
and defects with the
[bug form](https://github.com/avlayers/av-layers/issues/new?template=bug.yml)
(also linked from **About** in the app's `⋯` menu).

## Quick start

Use the pnpm version pinned in [package.json](package.json):

```sh
pnpm install
pnpm dev
```

`pnpm dev` builds a synthetic forecast, seeds local R2 state, and starts the
local API and preview map. To build a real forecast, see
[local development](docs/development.md#build-a-real-forecast) and
[terrain refinement](docs/development.md#terrain-refinement).

## Development checks

Complete [setup](docs/development.md#setup) in each new worktree.

- `pnpm test`: unit tests.
- `pnpm test:integration`: local `workerd` and slow build scenarios
  (`*.integration.test.ts`).
- `pnpm verify`: lint, workflow lint (`actionlint`), typecheck, unused code
  (`knip`), `docs:check`, builds, and both test suites.

For structural changes, compare against a checkout of `main`:

- `pnpm api-golden --baseline ../main`: checks every API route.
- `pnpm visual-check --baseline ../main --out output/visual`: compares map
  screenshots across all themes.
- `pnpm preview:screens`: compares preview chrome states against `origin/main`
  pixel for pixel.

## Project layout

See [architecture](docs/architecture.md#workspace-map) for detailed ownership.

- [apps/batch](apps/batch/README.md): weather source adapters and forecast builds.
- [apps/api](apps/api/README.md): Cloudflare Worker serving manifests, map data,
  and point samples.
- [apps/preview](apps/preview/README.md): standalone MapLibre GL viewer and
  launch pages.
- [apps/archive](apps/archive/README.md): historical ledger drain, point/profile
  extraction, and WRF grid archival.
- [packages/contracts](packages/contracts/README.md): wire schemas, model/layer
  definitions, grids, and palettes.
- [packages/client](packages/client/README.md): pinned API requests, map
  transport, and point series controllers.
- [packages/forecast](packages/forecast/README.md): frame derivation, terrain
  columns, grid sampling, and sample-pack layout.
- [packages/solar](packages/solar/README.md): solar position, sunrise/sunset,
  and grid daylight checks.
- [packages/thermodynamics](packages/thermodynamics/README.md): dry-air
  thermodynamics and parcel equations.
- [packages/soaring](packages/soaring/README.md): thermal lift depth, updraft
  velocity, convergence, and star ratings.
- [packages/windgram](packages/windgram/README.md): Windgram, Sounding,
  Meteogram, and route profile charts.

## Documentation

- [Architecture](docs/architecture.md): workspace map, pipeline, and storage.
- [Data guide](docs/data.md): layers, units, coverage, time windows, and on-disk
  formats.
- [Science](docs/science.md): lift, terrain columns, convergence, stars, storms,
  and clouds.
- [Development](docs/development.md): local setup, builds, tests, and
  troubleshooting.
- [Operations](docs/operations.md): GitHub Actions builds, deploys, rollbacks,
  and archival.
- [Runbook](docs/runbook.md): production incident procedures.
- [Serving budgets](docs/serving-budgets.md): API and browser cache, memory, and
  request limits.
- [Preview performance](docs/preview-performance.md): scrub/byte benchmarks,
  offline packs, and bundle caps.
- [Extensions](docs/extensions.md): adding models, protocols, layers, and format
  versions.
- [Deployments](docs/status.md): live URLs and workflow history.
- [Decisions](docs/decisions/README.md): architecture decision records.
- [Compare](docs/compare/README.md): AV Layers beside Windy, meteoblue,
  SkySight, and other soaring tools.
- [Roadmap](docs/roadmap.md) & [Issues](docs/issues.md): planned work and issue
  conventions.
- [Contributing](CONTRIBUTING.md): CLA, setup, and PR checklist.

Source data and third-party notices live in
[THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).

## License

[AGPL-3.0-only](LICENSE). Contributions are accepted under the
[Contributor License Agreement](CLA.md); see [contributing](CONTRIBUTING.md).
