# AV Layers

Forecast maps, point samples, and atmospheric profiles for the
[configured models](docs/reference.md#configured-models), with their coverage. A
batch pipeline builds immutable forecast files in R2; a Cloudflare Worker serves
them to the web app ([Windmark](https://www.windmark.app)) and API clients.

Whole-domain terrain columns derive MSL and AGL lift
([science](docs/science.md#terrain-columns)). Live deployments and runs are
listed in [operations](docs/operations.md#deployments).

## For pilots

Open [www.windmark.app](https://www.windmark.app) (the hosted AV Layers app) on
phone or desktop; add it to the home screen to keep offline areas. Report
forecast misses with the
[forecast form](https://github.com/avlayers/av-layers/issues/new?template=forecast.yml)
and defects with the
[bug form](https://github.com/avlayers/av-layers/issues/new?template=bug.yml)
(also linked from **About** in the app's Settings).

The app sets no cookies. Cloudflare Web Analytics counts page views, referrers,
countries, browsers and load times without cookies or fingerprinting. The browser
stores your last view and recent launches. **Clear location data** in About
erases them. Point forecasts send coordinates to the forecast API. Links to
uncatalogued launches include coordinates and open without visit analytics.

## Quick start

```sh
pnpm install
pnpm dev
```

`pnpm dev` builds a synthetic forecast, seeds local R2 state, and starts the
local API and preview map. [Development](docs/development.md#setup) covers
setup and building a real forecast.

## Development checks

Run `pnpm verify` before a pull request;
[tests and builds](docs/development.md#tests-and-builds) lists what it runs and
the browser smokes.

## Project layout

[Architecture](docs/architecture.md#workspace-map) owns the workspace map.

## Documentation

- [Pilot workflows](docs/pilots.md): target roles, decision gates, constraints,
  and UX review seams.
- [Review lenses](docs/review.md): reviewer lenses, routing, and review stages.
- [Architecture](docs/architecture.md): workspace map, pipeline, and storage.
- [Reference](docs/reference.md): generated CLI options, configured models,
  layers, methods, and API routes.
- [Data guide](docs/data.md): layers, units, coverage, time windows, and on-disk
  formats.
- [Science](docs/science.md): lift, terrain columns, convergence, stars, storms,
  and clouds.
- [Development](docs/development.md): local setup, builds, tests, and
  troubleshooting.
- [Operations](docs/operations.md): live deployments, GitHub Actions builds,
  deploys, rollbacks, and archival.
- [Runbook](docs/runbook.md): production incident procedures.
- [Serving budgets](docs/serving-budgets.md): API and browser cache, memory, and
  request limits.
- [Preview performance](docs/preview-performance.md): scrub/byte benchmarks,
  offline packs, and bundle caps.
- [Extensions](docs/extensions.md): adding models, protocols, layers, and format
  versions.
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
