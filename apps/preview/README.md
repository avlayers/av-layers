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
  launches, and day/hour bar). Coordinate URLs (`/launches/@lat,lon`) stay
  unindexed. [launch-worker.ts](launch-worker.ts) injects titles, canonical
  URLs, and Open Graph tags; [public/_routes.json](public/_routes.json) keeps
  static assets direct.
- **`/windgram-fixtures.html`**: renders every Windgram fixture scenario
  (`?field=lapse&units=imperial` selects display variants).

## Core interactions

- **Fields and overlays**: one row holds the active Field (Dry top, Climb,
  Convergence, or Stars), wind/cloud/rain toggles, and `⋯` (isobars,
  convergence lines, terrain & wave, ascent only, wind style, theme, units,
  airspace, offline areas). Each Field remembers its row toggles; `⋯` switches
  apply globally. State persists in `av.fields.v1` and URL flags.
- **Model selection and updates**: Auto model selection follows
  [`@av/client`](../../packages/client/README.md#key-behaviors) and prefers a
  model with the chosen Field when its grid spacing is <= 2× the finest model's.
  Open pages pin their `buildId` and poll the catalog for newer cycles, offering
  **Update** in place (within the 15 s
  [pointer cache](../../docs/serving-budgets.md)).
- **Timeline**: star-coloured day chips sit above folded-night hour cells.
  Press/drag to scrub; hold a day chip (450 ms) for a lift overview preview. On
  GFS, outlook chips past the map horizon open the day's Windgram and mark large
  run-to-run shifts (`↑`/`↓` via [previous-stars.ts](src/app/previous-stars.ts)
  and [`outlookShifts`](../../packages/client/src/client-outlook-shift.ts)).
- **Point card and Windgram**: click the map or a launch to open a point card
  with wind rose, wind/gust, ceiling, climb, stars/hazards, a 06–21 local day
  strip, save star, external map links, and Windgram/Sounding views. The
  Windgram pre-renders at idle behind the card; on touch, a center reticle reads
  the active Field and wind while panning.
- **Route planner** (`X` or card `⋯ → Route`): drag turnpoints/midpoints,
  long-press/right-click to append, double-click/Delete to remove, draw in one
  stroke, and undo (`Ctrl+Z`/`Cmd+Z`). Samples each stretch at arrival time via
  the wind triangle, shows minimum clearance and wind slowdowns, exports
  `.xctsk` (with QR), `.cup`, `.gpx`, `.kml`, or a shared URL, and supports an
  Offline switch.
- **Feature guides**:
  - [Glide reach](src/features/glide/README.md): opened from the point card wing
    icon or a route turnpoint.
  - [Flying sites](src/features/sites/README.md): launch POIs, wind fit, search
    (`/`), and saved places (`av.places.v1`).
  - [Airspace](src/features/airspace/README.md): openAIP map tiles (`Z`) and
    chart overlays.
  - [Map themes](src/themes/README.md): Stone, Slate, Chart, and Classic over
    Mapterhorn DEM hillshade and OpenFreeMap vectors.
- **Keyboard shortcuts**: press `?` for all keyboard shortcuts
  ([shortcut-list.ts](src/features/controls/shortcut-list.ts)).

## Rendering and browser targets

- **Map channels**: numeric lift and scalar fields render on a shared deck.gl
  WebGL2 overlay ([map-deck.ts](src/features/map/map-deck.ts)) via
  [lift-map-overlay.ts](src/features/lift-map/lift-map-overlay.ts), with a lazy
  CPU fallback ([cpu-lift-host.ts](src/features/lift-map/cpu-lift-host.ts),
  512 px max edge, 8 ms slices) and a legacy palette-raster fallback
  ([raster-overlay.ts](src/features/raster/raster-overlay.ts),
  [ADR 0004](../../docs/decisions/0004-raster-stays-on-maplibre.md)).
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

- **Bootstrap & state**: [src/index.tsx](src/index.tsx),
  [src/launches.tsx](src/launches.tsx), [src/app.tsx](src/app.tsx),
  [src/stores/app-store.ts](src/stores/app-store.ts) (Signals store),
  [src/ui/glyphs.ts](src/ui/glyphs.ts).
- **Composition & wiring**:
  [create-preview-app.ts](src/app/create-preview-app.ts) builds
  [context.ts](src/app/context.ts) and wires sibling modules in `src/app/`
  (channel ops in [display-ops.ts](src/app/display-ops.ts), clock in
  [presentation-clock.ts](src/app/presentation-clock.ts), dismiss stack in
  [dismiss-stack.ts](src/app/dismiss-stack.ts)).
- **Channels & registries**: [src/channels/channel.ts](src/channels/channel.ts)
  (`MapChannel`), [src/channels/lift-surface.ts](src/channels/lift-surface.ts),
  [src/layers/registry.ts](src/layers/registry.ts),
  [src/layers/channels.ts](src/layers/channels.ts),
  [src/themes/](src/themes/README.md).
- **Features** (`src/features/`):
  - `forecast/`: [forecast-model.ts](src/features/forecast/forecast-model.ts).
  - `map/`: [map-controller.ts](src/features/map/map-controller.ts) (MapLibre
    lifetime, basemap, coverage seam, `tz-lookup` time zone).
  - `lift-map/`: [lift-map-overlay.ts](src/features/lift-map/lift-map-overlay.ts),
    [lift-map-layer.ts](src/features/lift-map/lift-map-layer.ts),
    [convergence-lines-channel.ts](src/features/lift-map/convergence-lines-channel.ts),
    [map-readout.ts](src/features/lift-map/map-readout.ts),
    [map-reticle.ts](src/features/lift-map/map-reticle.ts).
  - `raster/`: [raster-overlay.ts](src/features/raster/raster-overlay.ts).
  - `sky/`: [sky-composite.ts](src/features/sky/sky-composite.ts),
    [cloud-layer.ts](src/features/sky/cloud-layer.ts),
    [rain-layer.ts](src/features/sky/rain-layer.ts),
    [contours.ts](src/features/sky/contours.ts).
  - `wind/`: [wind-session.ts](src/features/wind/wind-session.ts),
    [wind-deck.ts](src/features/wind/wind-deck.ts),
    [wind-barbs-atlas.ts](src/features/wind/wind-barbs-atlas.ts).
  - `timeline/`: [timeline-controller.ts](src/features/timeline/timeline-controller.ts),
    [hour-scale.ts](src/features/timeline/hour-scale.ts).
  - `point/`: [point-session.ts](src/features/point/point-session.ts),
    [point-card.tsx](src/features/point/point-card.tsx).
  - `controls/`: [field-row.tsx](src/features/controls/field-row.tsx),
    [field-overlays.ts](src/features/controls/field-overlays.ts).
  - `route/`: [route-planner.tsx](src/features/route/route-planner.tsx),
    [route-editor.ts](src/features/route/route-editor.ts)
    ([ADR 0005](../../docs/decisions/0005-route-editor-is-custom.md)),
    [route-model.ts](src/features/route/route-model.ts),
    [route-export.ts](src/features/route/route-export.ts).
  - `sites/`, `glide/`, `airspace/`: see feature guides above.
  - `launches/`: [launch-page.tsx](src/features/launches/launch-page.tsx).
  - `location/`: [location-controller.ts](src/features/location/location-controller.ts).
  - `navigation/`: [url-state.ts](src/features/navigation/url-state.ts).

## Conventions

- UI views, imperative islands, and controller boundaries follow
  [DESIGN.md](DESIGN.md#models-views-commands); controllers are tested in Node
  without a browser.
- New map layer groups implement `MapChannel`, register in the root channel
  list, sync to `presentation-clock.ts` (`syncSky` / `beforeReveal`), and lease
  retained memory from `PreparationBudget`.
- New scalar map layers add a `scalar` record in
  [registry.ts](src/layers/registry.ts) and a
  [`FIELD_ENCODINGS`](../../packages/contracts/src/wind-data.ts) entry.
