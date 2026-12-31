# AV Layers

Free soaring forecasts for paraglider and hang glider pilots, on a
[map](https://www.windmark.app/) or [by launch](https://www.windmark.app/launches), without an
account. The redesign, v2, runs beside it at [/v2/](https://www.windmark.app/v2/).

## For pilots

| [Explore the map](https://www.windmark.app/?lat=-44.7&lon=169.2&z=9.5) | [Check a launch](https://www.windmark.app/?lat=-44.7155&lon=169.2180&z=9.5&site=-44.62020,169.21800) |
|---|---|
| ![Dry top and surface wind around Wānaka with the Clock below](docs/img/map.webp) | ![Mt Maude launch card showing wind, gust, lift and a Windgram button](docs/img/launch.webp) |

Wānaka and Mt Maude, New Zealand, 22 Dec 2026 at 14:00 local. Map ©
[OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
OpenMapTiles and OpenFreeMap. Terrain from [Mapterhorn](https://mapterhorn.com/attribution).
Launches from [ParaglidingEarth](https://www.paragliding.earth/) and OpenStreetMap. [Credits](THIRD_PARTY_NOTICES.txt).

In v1:

- **Pick a day** on the Clock and drag its hours under the needle. **Now** goes back.
- **Tap a launch or any point** for wind, gusts, climb and hazards. **Windgram** shows its
  whole day, and **⋯ → Models** compares forecasts.
- **Tap the selected Field** for its key. **Layers** has more Fields and airspace, and the wind
  height is on the right.
- **Plan a route** with turnpoints, a speed and a start time. **Download or share** gives a link
  or a task file.

**Settings → Help** names every mark on the screen.

### Before losing signal

Offline areas are in v1. On iPhone, add it to the Home Screen and open it from there first.

1. Open **Settings → Offline areas**, frame the area, tap **Download** and wait for the check
   mark.
2. In the list, set the hour, open the area and look for **Ready** beside each model of a
   Windgram you need; a model left blank has no forecast at that hour. **Add point** adds a
   place inside the area.

Recent saved launches, and the one route with **Offline** on, download by themselves on Wi-Fi.
If the list shows **Manual**, start them there. **Retained** marks an older run, kept because
its model was unavailable.

Satellite, Ridge, route suggestions and Wave cross-sections need a connection.

### Reports and privacy

Report a wrong forecast or a bug from **Settings → About** in v1, or **Settings → Report a
problem** in v2, or write to [contact@windmark.app](mailto:contact@windmark.app). A forecast
report from v1 is public and has the place in its link, so check it before you post.

A forecast for a point sends its coordinates to the forecast API, and the page of a launch
that is not in the catalogue has them in its address. Map tiles come from OpenFreeMap and
Mapterhorn, which see the area on the map. The page address holds the open view. Visits are counted with Cloudflare Web
Analytics, and browser errors are counted with release, browser family, message and script
frames (stripped of coordinates and paths), except on those pages. There are no cookies.

Saved places, routes and offline areas stay in the browser, and on iPhone each Home Screen app
has its own. In v1, **Clear location data** under About removes the last position, the map
view, recent launches and recent routes, and keeps what you saved. In v2,
**Settings → Privacy → Delete all data** removes everything, in both versions.

## Quick start

```sh
pnpm install
pnpm dev
```

`pnpm dev` starts the map and its API on a synthetic forecast.

## Development checks

```sh
pnpm verify
```

Run it before a pull request.

## Documentation

- **What to build:** [pilots](docs/pilots.md) and their [journeys](docs/journeys.md),
  [roadmap](docs/roadmap.md), [other apps](docs/compare/README.md)
- **How it works:** [architecture](docs/architecture.md), [data](docs/data.md),
  [science](docs/science.md), [reference](docs/reference.md),
  [decisions](docs/decisions/README.md)
- **Changing it:** [development](docs/development.md), [extensions](docs/extensions.md),
  [serving budgets](docs/serving-budgets.md), [performance](docs/preview-performance.md),
  [the swap to v2](docs/swap.md)
- **Taking part:** [contributing](CONTRIBUTING.md), [issues](docs/issues.md),
  [review](docs/review.md)
- **Running it:** [operations](docs/operations.md), [runbook](docs/runbook.md)

## License

[AGPL-3.0-only](LICENSE), with [notices](THIRD_PARTY_NOTICES.txt) for data and libraries.
