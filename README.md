# AV Layers

Forecast maps, point samples, and atmospheric profiles for GFS, ICON-EU, ICON
(New Zealand), RRFS, HRDPS, and av-wrf. A batch pipeline builds immutable
forecast files in R2; a Cloudflare Worker serves them to the web app
([Windmark](https://www.windmark.app)) and API clients.

Configured models live in [models.json](packages/contracts/config/models.json).
Whole-domain terrain columns derive MSL and AGL lift
([science](docs/science.md#terrain-columns)). Live deployments and runs are
listed in [deployments](docs/status.md).

Coverage spans 55°S–65°N outside Russia, China, Antarctica, Greenland, and most
of Africa (GFS includes South Africa, Namibia, Botswana, Lesotho, eSwatini,
Zimbabwe, Kenya, Tanzania, Morocco, Western Sahara, and Tunisia).

## For pilots

Open [www.windmark.app](https://www.windmark.app) (the hosted AV Layers app) on
phone or desktop; add it to the home screen to keep offline areas. Report
forecast misses with the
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
local API and preview map. See
[local development](docs/development.md#build-a-real-forecast) to build a real
forecast.

## Development checks

Complete [setup](docs/development.md#setup) in each new worktree:

- `pnpm test`: unit tests.
- `pnpm test:integration`: local `workerd` and slow build scenarios.
- `pnpm verify`: lint, workflow lint (`actionlint`), typecheck, `knip`,
  `docs:check`, builds, and both test suites.

See [tests and builds](docs/development.md#tests-and-builds) for browser smokes
and structural comparison checks (`api-golden`, `visual-check`,
`preview:screens`).

## Project layout

[Architecture](docs/architecture.md#workspace-map) owns the workspace map:

- `apps/`: `batch` (source adapters and builds), `api` (Cloudflare Worker),
  `preview` (MapLibre GL map and `/launches`), and `archive` (historical
  extraction).
- `packages/`: `contracts`, `client`, `forecast`, `solar`, `thermodynamics`,
  `soaring`, and `windgram`.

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
