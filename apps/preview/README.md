# `@av/preview`

Standalone MapLibre GL viewer for forecast maps, point time series, routes,
glide reach, and `/launches` pages. Chrome follows the
[design system](DESIGN.md).

```sh
pnpm dev                                              # local API + map on synthetic fixture
AV_API_BASE=http://127.0.0.1:8787 pnpm --filter @av/preview dev
pnpm test apps/preview packages/client packages/windgram
pnpm smoke:wind --fixture
pnpm --filter @av/preview build
```

`AV_API_BASE` defaults to `http://localhost:8787`. Set
`VITE_OFFLINE_FIXTURE=true` when serving the synthetic fixture.

## Pages and routes

- **`/`** ([index.html](index.html), [src/index.tsx](src/index.tsx)): full map
  viewer. URLs without a camera, model, site, or route restore the last view
  from `av.view.v1` ([stored-view.ts](src/features/navigation/stored-view.ts)).
- **`/launches` & `/launches/<slug>`** ([launches.html](launches.html),
  [src/launches.tsx](src/launches.tsx)): zero-MapLibre launch directory and
  per-launch forecast page (Windgram, Meteogram, Sounding, Models, nearby
  launches, and day/hour bar). [Launch links](src/features/launches/launch-link.ts)
  carry the forecast time and display settings. A run pin requires a concrete
  model. Coordinate URLs (`/launches/@lat,lon`) stay unindexed.
  [launch-worker.ts](launch-worker.ts) names the selected hour in launch time
  in public Open Graph previews. The canonical URL stays with the launch.
  [Launch page jobs](../../docs/research/launch-workflows.md) lists the club pilot checks and phone baseline.
  [public/_routes.json](public/_routes.json) keeps static assets direct.
- **`/windgram-fixtures.html`** renders synthetic and recorded forecasts.
  Try `?height=full&units=imperial` or change the theme in the gallery.

## Core interactions

- **Fields and overlays**. The dock above the Clock holds Dry top, Ridge,
  Convergence, Stars, Clouds, Precip and Layers. Layers holds all
  Fields, isobars, convergence lines, wind style and airspace. Choose Dry climb
  there or press `T`. Tap the active Field to open its key.
  Hover and the touch reticle read Ridge net climb from the displayed cell.
  The cell still reads too strong, lee, inversion or unknown even with hatching off.
  In the Ridge key, **Hazard hatching** starts off. Turn it on to see
  strong wind, lee and inversion patterns. These hazards always suppress climb.
  Unknown dots and launch warnings stay visible.
  The wind column (top of lift, a ladder of
  heights, surface, on/off, AGL | MSL) sits at the right edge. Settings (gear)
  holds units, themes, offline areas, Help and About. Sheets load after the
  first forecast. State persists in `av.fields.v1` and URL flags.
- **Units**. Choose a preset, then **Climb** for m/s or ft/min. Choosing a
  preset resets climb. Saved `av.units` takes precedence over an explicit
  `units` link, then locale. [Unit values](../../packages/contracts/src/units.ts)
  travel on links that already carry units. Screenshots use the displayed units.
- **Compare favourites**. In Search, select a pair to keep both places on
  the map while the Clock moves. Each settled hour reads both points in
  one request online. Offline, each saved hour stands on its own. Reopen
  Search or close the comparison to clear it.
- **Model selection and updates**: Auto model selection follows
  [`@av/client`](../../packages/client/README.md#key-behaviors) and prefers a
  model with the chosen Field when its grid spacing is <= 2× the finest model's.
  An open forecast pins its `buildId`. [Catalog checks](src/features/forecast/run-update.ts)
  normally run at five-minute intervals and detect newer cycles, corrections
  and explicit rollbacks.
- **Clock** ([shell/clock.ts](src/shell/clock.ts)): one continuous tape under
  a fixed needle, with a star-coloured ribbon and a week bar of day chips.
  Drag anywhere on it to scrub (the week bar drags the tape too), tap a day
  chip to jump to it; arrow keys step an hour. On
  GFS, outlook chips past the map horizon open the day's Windgram and mark large
  run-to-run shifts (`↑`/`↓` via [previous-stars.ts](src/app/previous-stars.ts)
  and [`outlookShifts`](../../packages/client/src/client-outlook-shift.ts)).
- **Point card and Windgram**. Click the map or a launch for the wind rose,
  gust, ceiling, climb, stars and hazards. Tap the rose for the day's wind.
  At a numeric wind height the card adds that wind to the surface rose.
  The open strip shows the selected hour's wind beside both levels and SFC.
  Open Windgram, Sounding or Meteogram from the card and Models from `⋯`.
  A named launch links to its forecast page. There, tap the rose for wind,
  signed ceiling, gust and peak net for that hour and the next two steps.
  **Nearby launches → Compare wind** reads the nearest three launches
  for the same hour and pins their links to the sampled run. The surface rows
  retain warnings. Open a launch for its rating and wind above the crest.
  An arrow over a slope beside climb marks positive Ridge lift at the pin and hour.
  Tap, hover or focus it for net climb, even with the Ridge field off.
  The Windgram pre-renders at idle behind the card. On touch, a center reticle reads
  the active Field and wind while panning.
- **Route planner** (`X` or card `⋯ → Route`): drag turnpoints/midpoints,
  long-press/right-click to append, double-click/Delete to remove, draw in one
  stroke, and undo (`Ctrl+Z`/`Cmd+Z`). XC samples the forecast at arrival.
  Air applies the [wind triangle](src/features/route/route-reading.ts). When
  the planner predicts no forward progress, later turnpoints show **—** for
  arrival. Ground uses the entered ground average.
  A turnpoint’s **Forecast here** opens the nearest available arrival hour or
  shows **Map time** when arrival is unknown. [Wave](src/features/route/wave-transect.tsx)
  uses one map hour across the route. [Scenarios](src/features/route/route-sensitivity.ts)
  preview later starts or slower flight. **⋯ → Air** compares finish times
  and limiting legs at three speeds using loaded packs. Tap a speed to set it or a leg to preview it.
  **Download or share → Driver view** shows the finish flag, arrival and
  nearest weather hour on the finish clock. **Driver link** opens that view.
  **Copy link** and the route QR code keep the planned start and fit the task
  on the receiving map. Export
  `.xctsk` (with QR), `.cup`, `.gpx` or `.kml`.
- **Offline**. Production builds use the service worker, Cache Storage and
  IndexedDB for saved places, the route's Offline switch and Settings → Offline
  areas. [Download policy](src/platform/network.ts) controls automatic sync.
  [Pack status](src/features/packs/pack-store.ts) distinguishes usable data from
  a complete download. Letters identify saved points on the map and in
  the list. The nearest alternative keeps a return to the requested pin.
  Packs omit Ridge tiles and Wave transects.
- **Feature guides**:
  - [Glide reach](src/features/glide/README.md): opened from the point card wing
    icon or a route turnpoint.
  - [Flying sites](src/features/sites/README.md): launch POIs, wind fit, search
    (`/`), and saved places (`av.places.v1`).
  - [Airspace](src/features/airspace/README.md): openAIP map tiles (`Z`) and
    chart overlays.
  - [Map themes](src/themes/README.md): Stone, Slate, Chart, and Classic over
    Mapterhorn DEM hillshade and OpenFreeMap vectors.
    [Otago source check](../../docs/research/otago-terrain.md) traces resolution changes at launches.
- **Keyboard shortcuts**: press `?` for all keyboard shortcuts
  ([help.tsx](src/shell/help.tsx)); [shortcuts.ts](src/app/shortcuts.ts) acts on them.

## Rendering and browser targets

- **Map channels**: numeric lift and scalar fields render on a shared deck.gl
  WebGL2 overlay ([map-deck.ts](src/features/map/map-deck.ts)) via
  [lift-map-overlay.ts](src/features/lift-map/lift-map-overlay.ts), with a lazy
  CPU fallback ([cpu-lift-host.ts](src/features/lift-map/cpu-lift-host.ts),
  512 px max edge, 8 ms slices).
- **Wind and sky**: numeric wind renders GPU particles (`WindParticleLayer`) and
  WMO/ICAO barbs (calm + 5–280 kt atlas, on-demand above 280 kt;
  [wind-deck.ts](src/features/wind/wind-deck.ts),
  [wind-barbs-atlas.ts](src/features/wind/wind-barbs-atlas.ts)).
  [sky-composite.ts](src/features/sky/sky-composite.ts) renders clouds (65%
  broken, 85% overcast), isobars, and animated rain
  ([rain-layer.ts](src/features/sky/rain-layer.ts)).
- **Browser floor and budgets**: targets Safari 17.4, Chrome 116, and Firefox
  124 (`AbortSignal.any`). [vite.config.ts](vite.config.ts) enforces transfer
  caps ([preview performance](../../docs/preview-performance.md)) and rejects
  server modules in browser chunks.

## Source layout

- `src/index.tsx`, `src/launches.tsx`: page entry points.
- `src/shell/`: the map shell ([app.tsx](src/shell/app.tsx)): top bar, right
  column, wind column, Field dock, place sheet, Clock and sheets.
- `src/app/`: composition and wiring, from
  [create-preview-app.ts](src/app/create-preview-app.ts).
- `src/stores/`: the Signals app store.
- `src/channels/`, `src/layers/`: map channels and the layer registry.
- `src/features/`: one folder per feature (guides under
  [core interactions](#core-interactions)).
- `src/themes/`: [map themes](src/themes/README.md).
- `src/platform/`, `src/ui/`, `src/styles/`, `src/sw/`: browser services,
  shared glyphs and widgets, global CSS, and the service worker
  ([ADR 0006](../../docs/decisions/0006-service-worker.md)).

## Conventions

- UI views, imperative islands, and controller boundaries follow
  [DESIGN.md](DESIGN.md#models-views-commands); controllers are tested in Node
  without a browser.
- New map layer groups implement [MapChannel](src/channels/channel.ts),
  register in [create-preview-app.ts](src/app/create-preview-app.ts), follow the
  [displayed hour](src/app/presentation-clock.ts) and lease retained memory
  from `PreparationBudget`.
- New scalar map layers add a `scalar` record in
  [registry.ts](src/layers/registry.ts) and a
  [`FIELD_ENCODINGS`](../../packages/contracts/src/wind-data.ts) entry.
