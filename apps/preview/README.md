# Map preview

Standalone MapLibre GL viewer for forecast maps, point time series, routes,
glide reach, and `/launches` pages. Chrome follows the
[design system](DESIGN.md).

```sh
pnpm dev                                              # local API + map on synthetic fixture
AV_API_BASE=http://127.0.0.1:8787 pnpm --filter @av/preview dev
pnpm exec vitest run --project unit apps/preview packages/client packages/windgram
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
  per-launch forecast page (synchronized Windgram, Meteogram, Sounding, Models
  comparison, nearby launches, and day/hour bar). Coordinate URLs
  (`/launches/@lat,lon`) stay unindexed. [launch-worker.ts](launch-worker.ts)
  injects titles, canonical URLs, and Open Graph tags;
  [public/_routes.json](public/_routes.json) keeps static assets direct.
- **`/windgram-fixtures.html`**: renders every Windgram fixture scenario
  (`?field=lapse&units=imperial` selects display variants).

## Core interactions

- **Fields and overlays**: one row holds the active Field (Dry top, Climb,
  Convergence, or Stars; one draws at a time), wind/cloud/rain toggles, and `⋯`
  (isobars, convergence lines, terrain & wave, ascent only, wind style, theme,
  units, airspace, offline areas). Each Field remembers its wind/cloud/rain
  toggles; `⋯` switches apply across Fields. State persists in `av.fields.v1`
  and URL flags.
- **Model selection and updates**: Auto selects the finest model covering the
  map center (or >= 15% of the viewport when center is outside), preferring a
  model that supplies the chosen Field if its grid spacing is at most 2× the
  finest model's. Globe views select GFS directly. Open pages pin their build ID
  and poll the catalog for newer cycles, offering **Update** to adopt a new run
  in place (subject to the 15 s
  [pointer cache](../../docs/serving-budgets.md)).
- **Timeline**: day chips (colored by XC star rating) sit above folded-night
  hour cells. Press or drag hours to scrub; long-press a day chip (450 ms) for a
  lift overview preview. On GFS, days past the map horizon open the day's
  Windgram and mark large run-to-run star shifts (`↑`/`↓` via
  [previous-stars.ts](src/app/previous-stars.ts) and
  [`outlookShifts`](../../packages/client/src/client-outlook-shift.ts)).
  Requested UTC instant persists across models.
- **Point card and Windgram**: click the map or a launch to open a point card
  with ground-wind rose, wind/gust, ceiling (`▲ TOL` or cloud base), peak net
  climb, stars/hazards, a 06–21 local day strip (hidden below 560 px height),
  save star, external map links, and Windgram/Sounding views. The Windgram
  pre-renders at idle behind the card. On touch, a center reticle reads the
  active Field and wind while panning or scrubbing.
- **Route planner** (`X` or card `⋯ → Route`): drag turnpoints or midpoints,
  long-press/right-click to append, double-click/Delete to remove, draw in one
  stroke, and undo with `Ctrl+Z`/`Cmd+Z`. Samples each stretch at arrival time
  using the wind triangle, shows minimum ground clearance, flags headwind/crosswind
  slowdowns, and exports `.xctsk` (with QR), `.cup`, `.gpx`, `.kml`, or a shared
  URL. Offline switch pins route packs on device.
- **Glide, sites, airspace, and themes**:
  - [Glide reach](src/features/glide/README.md): opened from the point card wing
    icon or a route turnpoint.
  - [Flying sites](src/features/sites/README.md): launch POIs, wind fit, search
    (`/`), and saved places (`av.places.v1`).
  - [Airspace](src/features/airspace/README.md): openAIP map tiles (`Z`) and
    chart overlays.
  - [Map themes](src/themes/README.md): Stone, Slate, Chart, and Classic over
    Mapterhorn DEM hillshade and OpenFreeMap vectors; per-theme/field opacity
    persists when changed.
- **Keyboard shortcuts**: `F` opens Windgram at map center; `Escape` closes the
  top popover or steps back; arrows step hours, `PageUp`/`PageDown` step days,
  `Home`/`End` jump day ends; `L`/`T`/`C`/`K` pick Field (`V` previous);
  `W`/`O`/`R`/`I` toggle wind/clouds/rain/isobars; `P`/Space peeks terrain;
  `[`/`]` cycle themes; `?` lists all shortcuts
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
  0–280 kt WMO/ICAO barbs ([wind-deck.ts](src/features/wind/wind-deck.ts),
  [wind-barbs-atlas.ts](src/features/wind/wind-barbs-atlas.ts)).
  [sky-composite.ts](src/features/sky/sky-composite.ts) renders clouds (65%
  broken, 85% overcast), isobars, and animated rain
  ([rain-layer.ts](src/features/sky/rain-layer.ts)).
- **Browser floor and budgets**: targets Safari 17.4, Chrome 116, and Firefox
  124 (`AbortSignal.any`). [vite.config.ts](vite.config.ts) enforces startup,
  lazy, and CSS transfer caps
  ([preview performance](../../docs/preview-performance.md)) and rejects server
  modules in browser chunks.

## Source layout

- **Bootstrap & layout**: [src/index.tsx](src/index.tsx),
  [src/launches.tsx](src/launches.tsx), [src/app.tsx](src/app.tsx),
  [src/stores/app-store.ts](src/stores/app-store.ts) (Signals state boundary),
  [src/ui/glyphs.ts](src/ui/glyphs.ts).
- **Composition & wiring** (`src/app/`):
  [create-preview-app.ts](src/app/create-preview-app.ts) builds
  [context.ts](src/app/context.ts) and wires
  [display-ops.ts](src/app/display-ops.ts),
  [forecast-wiring.ts](src/app/forecast-wiring.ts),
  [url-wiring.ts](src/app/url-wiring.ts),
  [command-handlers.ts](src/app/command-handlers.ts),
  [map-wiring.ts](src/app/map-wiring.ts),
  [page-lifecycle.ts](src/app/page-lifecycle.ts),
  [presentation-clock.ts](src/app/presentation-clock.ts),
  [wind-wiring.ts](src/app/wind-wiring.ts),
  [point-wiring.ts](src/app/point-wiring.ts),
  [route-wiring.ts](src/app/route-wiring.ts),
  [lift-router.ts](src/app/lift-router.ts),
  [lift-fallback-report.ts](src/app/lift-fallback-report.ts),
  [shortcuts.ts](src/app/shortcuts.ts),
  [dismiss-stack.ts](src/app/dismiss-stack.ts), and
  [overlay-status.ts](src/app/overlay-status.ts).
- **Channels & registries**: [src/channels/channel.ts](src/channels/channel.ts)
  (`MapChannel`), [src/channels/lift-surface.ts](src/channels/lift-surface.ts),
  [src/layers/registry.ts](src/layers/registry.ts),
  [src/layers/channels.ts](src/layers/channels.ts),
  [src/themes/](src/themes/README.md).
- **Features** (`src/features/`):
  - `forecast/`: [forecast-model.ts](src/features/forecast/forecast-model.ts).
  - `map/`: [map-controller.ts](src/features/map/map-controller.ts) (MapLibre
    lifetime, basemap, coverage seam, `tz-lookup` civil time zone).
  - `lift-map/`: [lift-map-overlay.ts](src/features/lift-map/lift-map-overlay.ts),
    [lift-map-layer.ts](src/features/lift-map/lift-map-layer.ts),
    [lift-colour.ts](src/features/lift-map/lift-colour.ts),
    [numeric-kinds.ts](src/features/lift-map/numeric-kinds.ts),
    [convergence-lines-channel.ts](src/features/lift-map/convergence-lines-channel.ts),
    [map-readout.ts](src/features/lift-map/map-readout.ts),
    [map-reticle.ts](src/features/lift-map/map-reticle.ts).
  - `raster/`: [raster-overlay.ts](src/features/raster/raster-overlay.ts),
    [raster-slots.ts](src/features/raster/raster-slots.ts),
    [raster-staging.ts](src/features/raster/raster-staging.ts),
    [raster-prefetch.ts](src/features/raster/raster-prefetch.ts),
    [raster-overview.ts](src/features/raster/raster-overview.ts).
  - `sky/`: [sky-composite.ts](src/features/sky/sky-composite.ts),
    [cloud-layer.ts](src/features/sky/cloud-layer.ts),
    [rain-layer.ts](src/features/sky/rain-layer.ts),
    [rain-animator.ts](src/features/sky/rain-animator.ts),
    [contours.ts](src/features/sky/contours.ts),
    [lon-window.ts](src/features/sky/lon-window.ts).
  - `wind/`: [wind-session.ts](src/features/wind/wind-session.ts),
    [wind-deck.ts](src/features/wind/wind-deck.ts),
    [wind-barbs-atlas.ts](src/features/wind/wind-barbs-atlas.ts).
  - `timeline/`: [timeline-controller.ts](src/features/timeline/timeline-controller.ts),
    [hour-scale.ts](src/features/timeline/hour-scale.ts).
  - `point/`: [point-session.ts](src/features/point/point-session.ts),
    [point-card.tsx](src/features/point/point-card.tsx),
    [point-anchor.ts](src/features/point/point-anchor.ts).
  - `controls/`: [field-row.tsx](src/features/controls/field-row.tsx),
    [field-overlays.ts](src/features/controls/field-overlays.ts).
  - `route/`: [route-planner.tsx](src/features/route/route-planner.tsx),
    [route-editor.ts](src/features/route/route-editor.ts)
    ([ADR 0005](../../docs/decisions/0005-route-editor-is-custom.md)),
    [route-model.ts](src/features/route/route-model.ts),
    [route-forecast.ts](src/features/route/route-forecast.ts),
    [route-ground.ts](src/features/route/route-ground.ts),
    [route-export.ts](src/features/route/route-export.ts).
  - `sites/`: [sites-layer.ts](src/features/sites/sites-layer.ts)
    ([README](src/features/sites/README.md)).
  - `glide/`: [README](src/features/glide/README.md).
  - `airspace/`: [README](src/features/airspace/README.md).
  - `launches/`: [launch-page.tsx](src/features/launches/launch-page.tsx).
  - `location/`: [location-controller.ts](src/features/location/location-controller.ts).
  - `navigation/`: [url-state.ts](src/features/navigation/url-state.ts).

## Conventions

- Ordinary UI is Preact/TSX reading readonly store slices and calling
  `PreviewCommands`; imperative islands handle hot per-frame hosts (`#map`,
  timeline, wind controls).
- Controllers own async work and resources and are tested in Node without a
  browser.
- New map layer groups implement `MapChannel`, register in the root channel
  list, sync to `presentation-clock.ts` (`syncSky` / `beforeReveal`), and lease
  retained memory from `PreparationBudget`.
- New scalar map layers add a `scalar` record in
  [registry.ts](src/layers/registry.ts) and a
  [`FIELD_ENCODINGS`](../../packages/contracts/src/wind-data.ts) entry.
