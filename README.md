# AV Layers

Free soaring forecasts for paraglider and hang glider pilots. Open the
[map](https://www.windmark.app/) or [find a launch](https://www.windmark.app/launches)
on phone or desktop. No account required. The redesign, v2, runs beside it at
[/v2/](https://www.windmark.app/v2/).

## For pilots

The steps below are for v1.

| [Explore the map](https://www.windmark.app/?lat=-44.7&lon=169.2&z=9.5) | [Check a launch](https://www.windmark.app/?lat=-44.7155&lon=169.2180&z=9.5&site=-44.62020,169.21800) |
|---|---|
| ![Dry top and surface wind around Wānaka with the Clock below](docs/img/map.webp) | ![Mt Maude launch card showing wind, gust, lift and a Windgram button](docs/img/launch.webp) |

Wānaka and Mt Maude, New Zealand, 22 Dec 2026 at 14:00 local. Map ©
[OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
OpenMapTiles and OpenFreeMap. Terrain from [Mapterhorn](https://mapterhorn.com/attribution).
Launches from [ParaglidingEarth](https://www.paragliding.earth/) and OpenStreetMap. [Credits](THIRD_PARTY_NOTICES.txt).

- **Pick a day.** Search for a launch, town or coordinates. Tap a day on
  the Clock, then drag the hours under the needle. Tap **Now** to return.
- **Check the hour.** Tap a launch or any point for wind, gusts, climb and
  hazards. Open **Windgram** for the day or **⋯ → Models** to compare forecasts.
  The model button shows the run and its age.
- **Read the map.** Tap the selected Field for its key. **Layers** holds
  airspace and more Fields. Change wind height on the right. **Settings**
  holds units and **Help**. Open Help for the glossary.
- **Take a route along.** Open the route planner, add turnpoints and set
  speed and start time. Use **Download or share** for the link or task file.
  A shared map link can include the selected point. Saved units take
  precedence on the receiving device.

### Before losing signal

Offline areas are in v1, at [windmark.app](https://www.windmark.app/); v2 needs a
connection. On iPhone, add v1 to the Home Screen and open it there first.
Open **Settings → Offline areas**, frame the area and tap **Download**.
Wait for the check mark. Open the list to see the age of each download
and retry interrupted transfers. **Retained** means the app kept an older
run when a model was unavailable.

A star saves the place. Downloads for recent saved launches and routes
with **Offline** on can still be waiting. Automatic downloads default to
detected Wi-Fi. If the list shows **Manual**, start the transfer there.

Set the hour and expand the area in the list. For each Windgram, look for
**Ready** beside the model. Use **Add point** for a missing location inside
the area. Satellite, Ridge, XC reach, route suggestions and Wave cross-sections
need a connection.

### Reports and privacy

In v1, **Settings → About** opens a [forecast report](https://github.com/avlayers/av-layers/issues/new?template=forecast.yml)
with the place, time and model, or a [bug report](https://github.com/avlayers/av-layers/issues/new?template=bug.yml)
without map coordinates. Check the link before posting publicly.
In v2, **Settings → Report a problem** opens an email.
You can also email [contact@windmark.app](mailto:contact@windmark.app).

Point forecasts send coordinates to the forecast API. The app uses
Cloudflare Web Analytics and sets no cookies. Links to uncatalogued launch
pages include coordinates and open without visit analytics.

In v1, **Clear location data** in About removes the saved location fix, last map
view and recent launches from this browser. Saved places and offline areas stay.
In v2, **Settings → Privacy → Delete all data** also deletes saved places, routes
and offline areas, in both versions. On iPhone, each Home Screen app keeps its own
data.

## For developers

A batch pipeline writes immutable forecasts to R2. Cloudflare Pages hosts
the [web app](apps/preview/README.md) and its [redesign](apps/web/README.md). Separate Workers serve the
[forecast API](apps/api/README.md) and [MCP tools](apps/mcp/README.md). See [models and coverage](docs/reference.md#configured-models)
and [live deployments](docs/operations.md#deployments).

## Quick start

```sh
pnpm install
pnpm dev
```

`pnpm dev` builds a synthetic forecast, seeds local R2 state, and starts the
local API and preview map. [Development](docs/development.md#setup) covers
setup and building a real forecast.

## Development checks

Run `pnpm verify` before a pull request. See [tests and builds](docs/development.md#tests-and-builds)
for the full list and browser checks.

## Documentation

- [Pilot workflows](docs/pilots.md): target roles, decision gates, constraints,
  and UX review seams.
- [Journeys](docs/journeys.md): the taps from each question of a pilot to its
  answer in v2.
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
- [The swap](docs/swap.md): what v2 needs before it replaces v1.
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
