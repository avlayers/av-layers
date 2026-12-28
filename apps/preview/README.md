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
`VITE_OFFLINE_FIXTURE=true` when serving the synthetic fixture. `VITE_AIRSPACE`
names the [airspace release](src/features/airspace/README.md) and
`VITE_SATELLITE_TILES` the [imagery Worker](../tiles/README.md). A build without
them omits the Airspace and Satellite switches. The dev server runs the imagery
Worker at `/tiles/`.

## Pages and routes

- **`/`** ([index.html](index.html), [src/index.tsx](src/index.tsx)): full map
  viewer. URLs without a camera, model, site, route or glide restore the last
  view from `av.view.v1` ([stored-view.ts](src/features/navigation/stored-view.ts)).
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
  Convergence, Stars, Clouds, Precip and Layers. Layers adds the XC, Dry climb
  (`T`), CAPE, Cloud base, Cloud cover and Visibility Fields, satellite imagery
  (`E`, plus Clear, Auto, and `Q1`–`Q4` seasonal modes when configured),
  airspace (`Z`), launches, isobars, convergence lines, wind style and Share
  view. Tap the active Field to open its key.
  Hover and the touch reticle read Ridge net climb from the displayed cell.
  The cell still reads too strong, lee, inversion or unknown even with hatching off.
  In the Ridge key, **Hazard hatching** starts off. Turn it on to see
  strong wind, lee and inversion patterns. These hazards always suppress climb.
  Unknown dots and launch warnings stay visible.
  **XC** ([xc-field.ts](src/features/xc/xc-field.ts)) colours the distance
  reachable from each point. Its key picks Open or Triangle, one of four wings,
  From hour or Day peak, and hazard hatching (starts on). The readout still
  marks hazards with hatching off.
  The wind column (top of lift, a ladder of
  heights, surface, on/off, AGL | MSL) sits at the right edge. Settings (gear)
  holds units, map and chart themes, offline areas, Help, About and the
  [version switch](../../docs/swap.md). Sheets load after the first forecast.
  State persists in `av.fields.v1` and URL flags. Launches stays out of the URL.
- **3D** beside Locate raises terrain under the current forecast or Glide.
  Ground and the raised Field load together. The flat view stays visible
  while they load. Press the switch again or touch the map to cancel.
  A level map opens at 48°. A tilted map keeps its angle. Right-drag or
  Ctrl-drag to rotate and tilt. Shift-drag zooms to a box. Twist two fingers
  to turn or slide them up and down together to tilt. Drag the pad with one
  finger or tap to step the tilt. Shift + arrows work on the map, the active
  switch and the pad. **2D** levels the view. The compass also faces north.
  Links, Route and Offline areas open flat. [Terrain view](src/features/map/terrain-view.ts)
  owns the display scale and returns to 2D if the centre has no terrain.
- **Model selection and updates**: Auto model selection follows
  [`@av/client`](../../packages/client/README.md#key-behaviors) and prefers a
  model with the chosen Field when its grid spacing is <= 2× the finest model's
  (any spacing for Visibility).
  An open forecast pins its `buildId`. [Catalog checks](src/features/forecast/run-update.ts)
  normally run at five-minute intervals and detect newer cycles, corrections
  and explicit rollbacks.
- **Clock** ([shell/clock.ts](src/shell/clock.ts)): one continuous tape under
  a fixed needle, with a star-coloured ribbon and a week bar of day chips.
  Drag anywhere on it to scrub (the week bar drags the tape too), tap a day
  chip to jump to it; arrow keys step an hour. On GFS and ICON-CH2, outlook
  chips past the map horizon open the day's Windgram and mark large
  run-to-run shifts (`↑`/`↓` via [previous-stars.ts](src/app/previous-stars.ts)
  and [`outlookShifts`](../../packages/client/src/client-outlook-shift.ts)).
  The last chip opens Auto's next model for the area, or the GFS outlook.
- **Point card and Windgram**. Click the map or a launch for the wind rose,
  gust, ceiling, climb, stars and hazards. Tap the rose for the day's wind.
  Open Windgram, Sounding or Meteogram from the card, and 3D view, Models or
  Route from `⋯`.
  A named launch links to its forecast page. There, tap the rose for wind,
  gust and peak net at the selected hour and the next two steps that day.
  An arrow over a slope beside climb marks positive Ridge lift at the pin and hour.
  Tap, hover or focus it for net climb, even with the Ridge field off.
  The Windgram pre-renders at idle behind the card. On touch, a center reticle reads
  the active Field and wind while panning.
- **Route planner** (`X` or card `⋯ → Route`): drag turnpoints/midpoints,
  long-press/right-click to append, double-click/Delete to remove, draw in one
  stroke, and undo (`Ctrl+Z`/`Cmd+Z`). **Suggest** offers FAI, flat triangle,
  out-and-return and open tasks for the chosen wing from the first turnpoint.
  The [XC card](src/features/route/route-xc-card.tsx) shows distance, and on tap
  points and duration. A triangle draws its FAI sectors and closing rings
  ([route-fai.ts](src/features/route/route-fai.ts)). XC samples the forecast at
  arrival.
  Air applies the [wind triangle](../../packages/client/src/route/reading.ts). When
  the planner predicts no forward progress, later turnpoints show **—** for
  arrival. Ground uses the entered ground average.
  A turnpoint’s **Forecast here** opens the nearest available arrival hour or
  shows **Map time** when arrival is unknown. [Wave](src/features/route/wave-transect.tsx)
  uses one map hour across the route. [Scenarios](../../packages/client/src/route/sensitivity.ts)
  preview later starts or slower flight. **Share** and the route QR code
  keep the planned start and fit the task on the receiving map. Export
  `.xctsk`, `.cup`, `.gpx` or `.kml`, or send the task to XCTrack by QR or link.
- **Offline**. Production builds use the service worker, Cache Storage and
  IndexedDB for saved launches, a launch page's **Download**, the route's
  Offline switch and Settings → Offline areas.
  [Download policy](src/platform/network.ts) controls automatic sync.
  [Pack status](src/features/packs/pack-store.ts) distinguishes usable data from
  a complete download. [Pack contents](../../docs/preview-performance.md#offline-packs)
  lists what still needs the network.
- **Feature guides**:
  - [Glide reach](src/features/glide/README.md): opened from the point card wing
    icon or a route turnpoint.
  - [3D launch view](src/features/snowglobe/README.md): 30 km WebGL2 basin for
    launch columns, clouds, wind, ridge lift, glide reach, airspace, and XC routes.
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
