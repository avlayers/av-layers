# AV Layers

Maps, native weather samples and full atmospheric profiles for GFS, ICON-EU,
ICON (New Zealand), RRFS, HRDPS and av-wrf. A batch job builds immutable
forecast files; an API serves them to map clients and Windgrams.

The forecast workflow runs the [configured models](packages/contracts/config/models.json)
in parallel; their source profiles select NOAA, DWD, ECCC or av-wrf inputs. Whole-domain
terrain columns derive MSL and AGL lift; see [science](docs/science.md#terrain-columns).
Coverage excludes Russia, China, Antarctica, Greenland and most of Africa; GFS
covers South Africa, Namibia, Botswana, Lesotho, eSwatini, Zimbabwe, Kenya,
Tanzania, Morocco, Western Sahara and Tunisia. See
[deployments](docs/status.md) for live applications and runs.

## For pilots

Open [www.windmark.app](https://www.windmark.app) on a phone or desktop; add it to the home screen to keep offline areas.
Report a forecast that missed with the [forecast form](https://github.com/avlayers/av-layers/issues/new?template=forecast.yml),
or a fault with the [bug form](https://github.com/avlayers/av-layers/issues/new?template=bug.yml). Both are linked from About in the app's ⋯ menu.

## Quick start

Use the pnpm version in [package.json](package.json). Run from the repository root:

```sh
pnpm install
pnpm tools:pmtiles
pnpm dev
```

This starts the local API and map with generated test data. Open the URL printed
by the development server. To build a real forecast, follow
[the forecast setup guide](docs/development.md#build-a-real-forecast).
The [terrain example](docs/development.md#terrain-refinement) uses
`--terrain-catalog-ref` and `--terrain-store-dir` for a local DEM store.

## Development checks

Complete [setup](docs/development.md#setup) in each new worktree.
Run `pnpm test` while working. `pnpm test:integration` exercises local workerd,
PMTiles and the slowest build scenarios (`*.integration.test.ts`). Run
`pnpm verify` for lint, workflow lint (pinned `actionlint`), types, unused code
(`knip`), both suites and app builds. CI runs verify, integration and the
browser smokes as parallel jobs.

For a structural change, compare against a checkout of `main`:
`pnpm api-golden --baseline ../main` checks every API route and
`pnpm visual-check --baseline ../main --out output/visual` compares map screenshots
for every theme, and `pnpm preview:screens` compares preview chrome states
against `origin/main` pixel for pixel.

[Local development](docs/development.md) covers test data and server options.

## Project layout

- [apps/batch](apps/batch/README.md): adapts weather sources and builds forecast files.
- [apps/api](apps/api/README.md): serves forecast manifests, tiles, and point samples.
- [apps/preview](apps/preview/README.md): standalone map.
- [packages/contracts](packages/contracts/README.md): wire schemas and shared forecast definitions.
- [packages/client](packages/client/README.md): pinned API requests and map transport.
- [packages/forecast](packages/forecast/README.md): frame derivation, grid sampling, and sample-pack layout.
- [packages/solar](packages/solar/README.md): solar position, sunrise/sunset, and grid daylight checks.
- [packages/thermodynamics](packages/thermodynamics/README.md): dry-air thermodynamics and parcel equations.
- [packages/soaring](packages/soaring/README.md): thermal lift depth and updraft calculations.
- [packages/windgram](packages/windgram/README.md): point windgram chart, scene, and height inspector.

## More information

- [Compare](docs/compare/README.md): AV Layers beside Windy, meteoblue, SkySight and other soaring forecasts.
- [Data guide](docs/data.md): units, coverage, forecast times, and missing values.
- [Science](docs/science.md): how lift and precipitation are calculated.
- [Development](docs/development.md): working on the code.
- [Operations](docs/operations.md): publishing forecasts and deploying the apps.
- [Runbook](docs/runbook.md): what to do when production breaks.
- [Deployments](docs/status.md): live applications and build history.
- [Decisions](docs/decisions/README.md): licence, libraries versus in-repo code, and map themes.
- [Roadmap](docs/roadmap.md): planned work synced with open issues.
- [Issues](docs/issues.md): titles, labels, priorities, and agent-ready issue specs.
- [Contributing](CONTRIBUTING.md): the contributor licence agreement and pull requests.

Source data and third-party license notices are in
[THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).

## License

[AGPL-3.0-only](LICENSE). Contributions are accepted under the
[contributor licence agreement](CLA.md); see [contributing](CONTRIBUTING.md).
