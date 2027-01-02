# AV Layers

Free soaring forecasts for paraglider and hang glider pilots, on a
[map](https://www.windmark.app/) or [by launch](https://www.windmark.app/launches), without an
account. The earlier app, v1, stays at [/v1/](https://www.windmark.app/v1/).

## For pilots

| [Explore the map](https://www.windmark.app/?lat=-44.7&lon=169.2&z=9.5) | [Check a launch](https://www.windmark.app/?lat=-44.7155&lon=169.2180&z=9.5&site=-44.62020,169.21800) |
|---|---|
| ![Top of lift and wind around Wānaka, with seven days in the bar below](docs/img/map.webp) | ![Mt Maude launch pane with verdict, wind and gusts, wind aloft and the hours of the day](docs/img/launch.webp) |

Wānaka and Mt Maude, New Zealand, 3 Jan 2027 at 14:00 local. Map ©
[OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
OpenMapTiles and OpenFreeMap. Terrain from [Mapterhorn](https://mapterhorn.com/attribution).
Launches from [ParaglidingEarth](https://www.paragliding.earth/) and OpenStreetMap. [Credits](THIRD_PARTY_NOTICES.txt).

- **Pick a day** in the bar at the bottom and drag its hours. **Play** runs through them.
- **Tap a launch** for its verdict, wind, gusts and lift. **⌃** opens the Windgram, Meteogram,
  Sounding, Models, Runs and Info. **Glide** and **Route** start from there too.
- **The map** shows the Top of lift and the wind. Swipe the legend for the next layer, or open
  **Layers** for all of them and airspace. The slider on the left sets the wind altitude; tap
  below it for **AGL** or **MSL**, which sets every height in the app. The ring at the centre
  (the pointer on a computer) reads the layer, the wind and the ground height there.
- **Plan a route** with the Route planner: turnpoints, the time at each, the wind on every leg,
  and XC tasks from a launch. **Share** sends a link, a pickup page for the driver, or the place
  in a maps app; **Export** puts the task on an instrument.
- **3D** flies the day above a place, or the route.

**Settings → Guide** names every sign and line.

### Before losing signal

On iPhone, add it to the Home Screen and open it from there first.

- **Save** a launch (☆): its area downloads, and its Info page shows **Download** or **Offline**.
- Turn on **Offline** in a route's Export.
- **Settings → Offline areas → Add**: frame the area, tap ⤓ and wait until the ring gives way
  to **Update**.

They update by themselves as set under **Auto update** in Offline areas (**Manual**: tap
**Update**). A clock beside an area's time marks an older run: expired, or kept because its
model was unavailable.

Satellite, Ridge, XC tasks and Wave cross-sections need a connection.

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
