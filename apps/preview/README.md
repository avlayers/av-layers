# Map preview

Standalone MapLibre GL viewer for forecast tiles and point time series.
Chrome follows the [design system](DESIGN.md).

Start both the local API and preview map with generated test data from the
repository root:

```sh
pnpm dev
```

To run, test, smoke-check, or build `@av/preview`:

```sh
AV_API_BASE=http://127.0.0.1:8787 pnpm --filter @av/preview dev
pnpm exec vitest run --project unit apps/preview packages/client packages/windgram
pnpm smoke:wind --fixture
pnpm --filter @av/preview build
```

`AV_API_BASE` defaults to `http://localhost:8787`. Set
`VITE_OFFLINE_FIXTURE=true` when serving the synthetic fixture (`pnpm dev`).
An open page stays on its pinned build while you compare times. Every few
minutes, and when the tab regains focus, it asks the catalog whether the
model has a newer cycle and offers **Update**, which adopts the new run and
keeps the map, wind height, requested time and an open point forecast where
the run covers them
(subject to the API's 15-second [pointer cache](../../docs/serving-budgets.md)).

`/windgram-fixtures.html` draws every windgram fixture scenario; its query
(`?field=lapse&units=imperial`) picks the display variant to compare.

The [Pages Function](launch-worker.ts) adds titles, canonical URLs and Open Graph
metadata to named launch pages. [Routes](public/_routes.json) keep directory and asset
requests static. Coordinate pages stay unindexed.

`/launches` serves a standalone launch directory (by country, region and search)
and `/launches/<slug>` (or `/launches/@lat,lon`) renders a zero-MapLibre
forecast page for one launch with synchronized Windgram, Meteogram, Sounding
(Skew-T), Models comparison, nearby launches and a bottom day/hour bar.
[Vite](vite.config.ts) builds [launches.html](launches.html) separately from the map.

The wing beside the point card's save star opens [Glide](src/features/glide/README.md).
Drag the launch or pin a landing, then scrub the hours to compare arrival heights.
The route planner opens a selected leg in the same view.

Keyboard: **F** (or the first Tab stop, *Forecast at map centre*) opens the
Windgram at the map center. Escape closes the top popover, then goes back one
level (full screen to Windgram, Windgram to card, card to closed) and returns focus.
On a desktop or tablet the Windgram's corner button fills the screen above the dock at the chart's own shape. The arrow keys step
hours, **L**, **T**, **C** and **K** pick the Field and **V** the previous one,
**W**, **O**, **R** and **I** toggle wind, clouds, rain and isobars, **+** and
**−** zoom, **P** or held Space peeks at the terrain, **Enter**, **1** or **3**
open the Windgram from the card and **[**/**]** cycle themes. **?** lists every key.

One row holds the Field (glyphs for Dry top, Climb and Convergence, and a star for
the star rating; hover or long-press names one; one draws at a time), the wind,
cloud and rain toggles, and ⋯ for isobars, convergence lines, terrain and wave, ascent only, wind
style, theme and km / mi. A selected Field and an overlay that is on share one
accent fill. On a phone the row sits above the dock. A Field the model in view
lacks stays chosen, hatched, while Dry top draws. Each Field remembers its wind,
cloud and rain toggles; the ⋯ switches (isobars, convergence lines, terrain and
wave, ascent only) hold for every Field and start on, isobars aside. A switch
that draws nothing in the view keeps its state, dimmed, and Back and Forward
leave the ⋯ settings as they are. Both live in
`av.fields.v1`, and the app opens on the Field chosen last unless a link names
one. Links carry every
overlay flag; a view link without them shows the defaults. Clouds and rain draw
lighter over a drawn Field. The wind chip in the right column shows the wind
height and drops its slider down over the map.

Picking a model that draws any of the map view keeps the view, and an open
point it covers stays open as it was, redrawn by that model. A model with
nothing in view shows ↗ in the list; picking it moves the map to its region.

Auto selects the finest available forecast covering the map center and time, falling back to models covering at least 15% of the camera viewport when the center is over water or outside a regional domain, and clamping out-of-range timestamps to the nearest available frame.
With a Field chosen, Auto prefers a model that has the chosen Field over a finer one that lacks it, as long as its grid spacing is at most twice the finer one's (RRFS at 3 km over HRDPS at 2.5 km for Convergence, but never GFS at 28 km); otherwise the finer model stays and Lift draws in the Field's place. Toggling the Field can therefore switch the model, and the model chip says so.
A globe view, or a map without a location, selects GFS immediately without a center sample when that build is available.
A URL that names no camera, model, site or route opens on the last view the URL
showed (`av.view.v1`, [stored-view.ts](src/features/navigation/stored-view.ts)),
and under Auto asks for the catalog and the build Auto showed there at once.
Builds with numeric wind render GPU particles through the in-house
`WindParticleLayer` (deck.gl/luma.gl transform feedback) and
WMO/ICAO knot-feathered barbs through `@deck.gl/layers` (`IconLayer`s for the map-plane
barbs and upright labels). The barb atlas covers calm plus 5–280 kt in
both hemispheres and generates on-demand icons above 280 kt. Overlays share
MapLibre's WebGL2 context (`MapLibreOverlay`, interleaved) and re-attach on
`style.load`. Speed labels show `km/h` or `mph` at the selected height.
The basemap combines Mapterhorn DEM color-relief and multidirectional
hillshade with OpenFreeMap vector roads, borders, airfields, peaks, and place
labels across four map themes (Stone, Slate, Chart and Classic). Each theme
fixes its own lift palette and cloud and rain styling. It also sets the default opacity of Dry top and of Climb
(Classic 50% and 100%, the others 90%); the opacity slider keeps a choice per
theme and field, and a link carries it only once the pilot sets one there. Retired theme ids in old
links fall back to the nearest kept theme.
The offline fixture keeps the neutral background.

The timeline shows the selected time, displayed time and image quality separately.
Day chips run above the selected day's hours. Each chip carries that day's star
colours; the hours are cells in those colours, hazards hatched. Nights that hold
hours fold to a moon at each end, and that moon opens while the selected hour is
in it. A press on an hour goes straight to it and a drag stays on that day, with
the time in a bubble over the finger; the moons stay put until release. A tap on
a moon selects the night hour nearest daylight. A press on a day jumps to that
day at the same clock time, and a drag across the chips scrubs days. A day with
no hours is dashed. Holding a touch on another day for 450 ms shows that day's
preview frame above the rail, the active lift layer's overview for the current
view; lifting selects it, sliding scrubs, sliding up cancels. Each hour is
coloured by its XC star rating at the open point card, or at the map centre when
no card is open. On GFS the days past the map are hollow outlook chips that open the day's
Windgram. A muted ↑ or ↓ in a chip's corner marks a day whose best stars moved a lot,
or to or from a hazard, since the previous run; the chip's title and name and the
Windgram banner (`Tue · 4→2★`) give the figures, and a marked chip opens its Windgram
where the rail read it. The previous run is read at background priority once the
rail's stars are in, and only on GFS ([previous-stars.ts](src/app/previous-stars.ts),
[`outlookShifts`](../../packages/client/src/client-outlook-shift.ts)). Arrow keys step frames, PageUp/PageDown step a calendar day at the same local hour and Home/End
jump to the ends of the day. One history entry is made per gesture. While the
selected hour loads the readout notes the hour still on screen. The readout names the selected frame; the requested UTC instant is kept across models. Map
credits sit behind the ⓘ button. Previews need the lift layer to be visible.
There is no playback.
After the camera rests, every map frame of the active layer and the wind field
stay decoded for that view. A short pan and a time change reuse them. Fine tiles
replace a complete overview.

The startup bundle includes MapLibre and triggers Vite’s large-chunk warning.
The Windgram loads in a separate chunk while the first point card is up.
[Build checks](vite.config.ts) bound startup and lazy JavaScript and CSS transfer (see
[preview performance](../../docs/preview-performance.md)) and reject server modules in the browser output.
The preview targets Safari 17.4, Chrome 116 and Firefox 124 (`AbortSignal.any`), and uses platform features
up to that line without fallbacks.

Click the map to open a point card beside the point (on a phone, above the
row): a small ground-wind rose, then wind, lift and climb for the selected hour
as the Windgram's hover tile shows them (wind and gust on their barb-speed
colours, the ceiling behind `▲ TOL`, or behind the cloud where cloud base sets it, the peak net climb on its
Windgram band, as the route, Models and the Climb Field show it), the hour's stars or its hazard glyphs, and
Windgram and Sounding (Skew-T). The head holds the catalogue launch height (MSL), or the point's ground height, the day and hour, a star
that saves the point (a saved point's name renames in place; the star shows an
offline download), and `⋯` for Route, Models, Copy (`lat, lon`), Windy and Meteoblue (the point's view) and Google Maps (a pin on it), in a new tab. The same star sits
beside full screen and close on the Windgram. In AGL a named launch shows the ceiling over its catalogue height (`–` while that height loads, for at most 1.5 s, then the grid's height above ground); a ceiling below launch draws red in both references. The cloud's title holds the dry top. Under it a strip lays out the
hour's local day, 06 to 21, in
the map's star colours, hazard hours hatched and runs of 3★ or more bracketed;
pressing or dragging along it picks the hour. A phone screen under 560 px tall
drops the strip. The rose's wedge sits
on the rim the wind comes from; the reticle's arrow and the trails fly with it.
Around a launch, solid green arcs are good wind sectors and hatched ones
possible. The Windgram renders at idle behind the card, so it opens at once. A
click near a flying-site launch opens it there, and the search button or `/`
finds a launch by name, town, region or country ([sites](src/features/sites/README.md));
a site opens at 13:00 local until a link, day or hour selection commits a UTC instant. A mouse hover shows the
map field under the pointer. Dry top reads only at full grid detail. On touch, a reticle at the centre of
the map shows the Field and the wind at the chosen height while the map moves
or the hour scrubs, its arrow in the wind's barb-speed colour, swinging with each
hour; a finger pans straight through it, and a tap on its chip opens the card there. Every
notice is a toast in one stack under the top bar. The km / mi switch sets units.
Forecast settings change the horizon. Chart details hold height inspection and the legend.
A failed profile page leaves available lift visible.

The route button (or `X`, or Route on the point card) opens the route planner. A
line starts across the map: drag a point to move it, drag a midpoint to add one,
long-press (touch) or right-click to add a point at the end, and double-click,
right-click or tap then Delete to remove one. Draw replaces the route with one
stroke; Ctrl+Z (Cmd+Z) undoes. Points dropped near a launch snap to it. The
strip shows the distance and arrival times at the chosen speed from the selected
hour, and a profile along the route: ground, the lift top coloured by net climb,
dashed cloud base, the leg wind along the course, and a bar marking hazards (red)
and no data (grey). The least room between ceiling and ground shows on the head and on
the profile, rounded down to 50 m or 100 ft; where the ground stands above the ceiling both read negative, in red. Where only a
stretch's own ceiling comes within 500 m of its highest ground, the head warns without a figure. Each sample is read at its arrival hour at ground speed
(the wind triangle: cruise speed less what crabbing into the crosswind costs, plus the wind along the leg,
worked out for each sample's stretch, so a crosswind that changes sides along a leg still slows it); past a leg with no progress, times
and forecast stay unknown. A leg the wind slows a lot is named on the head from the stretch that loses it the most time: a headwind as the wind along it
with a minus (`−25`), a crosswind as the whole wind speed there (`25`); hover or tap the badge for its words. The Download menu's Offline switch keeps the route on the
device. A route too wide for one pack leaves the switch off. XCTrack shows a QR to scan, the app link and a `.xctsk` file; ⋯ also downloads
`.cup`, `.gpx` and `.kml` and copies a link that carries the route. A task (`.xctsk`,
its QR, `.cup`) carries every turnpoint's ground height or stays off; GPX and KML leave
an unknown height out. Without a network the model chip shows a no-signal mark and the
map dims outside held areas. Offline areas live under ⋯.

Chart times within the map horizon select raster frames. Later point times keep
the map frame and show both clocks as local time with UTC in parentheses. The
scalar chart covers builds that publish no native profiles.

## Source layout

- [src/index.tsx](src/index.tsx): the map bootstrap; [src/launches.tsx](src/launches.tsx) bootstraps the standalone `/launches` directory and launch pages ([src/features/launches/](src/features/launches/launch-page.tsx)).
- [src/ui/](src/ui/glyphs.ts): primitives (glyphs, toast, popover, switch, pill) ([DESIGN.md](DESIGN.md)).
- [src/app.tsx](src/app.tsx): the page layout; each view reads its own store slice and calls `PreviewCommands`. Labels, notes and toasts come from tested `*-model.ts` modules beside the views.
- [src/app/create-preview-app.ts](src/app/create-preview-app.ts): composition root. Builds the [context](src/app/context.ts) (store, services, live parts) and the wiring modules, then creates the map channels on `start`. Wiring modules call each other through the shared `PreviewOps` table in [display-ops.ts](src/app/display-ops.ts); views that derive purely from store signals (root chrome, frame status, tile notice) are `effect`s installed by `installDerivedViews`.
- [display-ops.ts](src/app/display-ops.ts), [forecast-wiring.ts](src/app/forecast-wiring.ts), [url-wiring.ts](src/app/url-wiring.ts), [command-handlers.ts](src/app/command-handlers.ts), [map-wiring.ts](src/app/map-wiring.ts), [page-lifecycle.ts](src/app/page-lifecycle.ts): channel and notice sync, forecast session events, URL write and history restore, UI commands, camera events, and back/forward-cache suspension and disposal.
- [src/app/presentation-clock.ts](src/app/presentation-clock.ts): the hour on screen, which wind, sky, convergence lines and the point card show. The Field leads while it is shown (peeking included); hidden, it loads nothing, the selected hour leads, and a layer not ready for it keeps its previous hour for up to 300 ms.
- [src/app/wind-wiring.ts](src/app/wind-wiring.ts), [point-wiring.ts](src/app/point-wiring.ts), [shortcuts.ts](src/app/shortcuts.ts), [overlay-status.ts](src/app/overlay-status.ts): wind, the point card, keyboard shortcuts (listed in [shortcut-list.ts](src/features/controls/shortcut-list.ts), with an off switch for single keys) and the raster status line.
- [src/channels/channel.ts](src/channels/channel.ts): `MapChannel`, the display contract the basemap, raster overlay, sky composite and wind overlay implement. [display-ops.ts](src/app/display-ops.ts) forwards theme, opacity, visibility, units and teardown to every channel in one loop.
- [src/themes/](src/themes/README.md): one data record per map theme plus the registry.
- [src/stores/app-store.ts](src/stores/app-store.ts): the Signals state boundary; views read it, controllers publish through narrow writer calls.
- [src/features/forecast/forecast-model.ts](src/features/forecast/forecast-model.ts): model/layer selection policy.
- [src/features/map/map-controller.ts](src/features/map/map-controller.ts): MapLibre lifetime, basemap, coverage seam and viewport bounds.
- [src/features/lift-map/lift-map-overlay.ts](src/features/lift-map/lift-map-overlay.ts): the numeric map. Builds with map-data draw lift and scalar-field layers from numeric mosaics on a deck.gl layer ([lift-map-layer.ts](src/features/lift-map/lift-map-layer.ts)) coloured by a ramp in the shader ([lift-colour.ts](src/features/lift-map/lift-colour.ts) is the same rule on the CPU, for day previews and the `pnpm smoke:lift-map` browser check), so hour, MSL/AGL, theme and opacity changes use mosaics already loaded. Where the GPU fails the shader, [cpu-lift-host.ts](src/features/lift-map/cpu-lift-host.ts) (a lazy chunk) colours the view on the CPU through each grid's projection and draws it as a MapLibre image, at most 512 px (`CPU_MAX_EDGE`) on its long edge, in 8 ms slices that finish before the next hour starts, so scrubbing shows each hour it reaches. [numeric-kinds.ts](src/features/lift-map/numeric-kinds.ts) holds what differs per layer family: lift from lift mosaics, and every layer with a `scalar` record in [registry.ts](src/layers/registry.ts) from its field. A new scalar layer needs that record and a [`FIELD_ENCODINGS`](../../packages/contracts/src/wind-data.ts) entry. [lift-router.ts](src/app/lift-router.ts) sends those layers there and other layers, and builds without readable map-data, to the raster overlay; both implement [`LiftSurface`](src/channels/lift-surface.ts). The lift map and wind share the map's one deck.gl overlay ([map-deck.ts](src/features/map/map-deck.ts)). The Field is the one fill on the map (Dry top, Climb, Convergence or Stars); [convergence-lines-channel.ts](src/features/lift-map/convergence-lines-channel.ts) draws convergence lines over any Field as MapLibre vectors, tracing the Convergence Field's own picture or loading one detailed hour itself.
- [src/features/raster/raster-overlay.ts](src/features/raster/raster-overlay.ts): the palette raster facade, for older lift builds without readable map-data and as the per-build or per-frame fallback when map-data fails to load (newer builds keep only a coarse pyramid for this, recorded as each artifact's `maxZoom`). [lift-fallback-report.ts](src/app/lift-fallback-report.ts) counts each fallback through `GET /v1/events/lift-fallback`, with `scope` `device` once per page when the GPU cannot run the numeric map shader (the CPU host then draws it) and `cpu` once per page when the CPU host fails too. It composes frame slots and budgets ([raster-slots.ts](src/features/raster/raster-slots.ts)), the overview-to-detail handoff ([raster-staging.ts](src/features/raster/raster-staging.ts)), prefetch planning ([raster-prefetch.ts](src/features/raster/raster-prefetch.ts)) and the low-zoom overview ([raster-overview.ts](src/features/raster/raster-overview.ts)). [ADR 0004](../../docs/decisions/0004-raster-stays-on-maplibre.md) says why it stays on MapLibre sources.
- [src/layers/registry.ts](src/layers/registry.ts), [channels.ts](src/layers/channels.ts): one record per layer id (lift pairing, legend text, remap mask, scalar range, ramps and help) and per dock channel (copy, shortcut, glyph, visibility field).
- [src/features/sky/sky-composite.ts](src/features/sky/sky-composite.ts): clouds, pressure and rain for the clock's hour ([display-ops.ts](src/app/display-ops.ts) `syncSky`). A channel without that hour's data stays empty and its layer button shows `loading` or `unavailable`. Cloud contours trace total cloud at the shared `SKY_COVER_TIERS` (65 % broken, 85 % overcast; [cloud-layer.ts](src/features/sky/cloud-layer.ts)), the same tiers as the legends and the Windgram sky strip; themes restyle them. [lon-window.ts](src/features/sky/lon-window.ts) keeps view windows whole across the dateline.
- [src/features/sky/rain-layer.ts](src/features/sky/rain-layer.ts): rain channel, composing the field source (the numeric `precip-rate` field, sampled onto a Mercator lattice and charged to the shared preparation budget), cuff and contour layers; [rain-animator.ts](src/features/sky/rain-animator.ts) draws the falling rain and [contours.ts](src/features/sky/contours.ts) is the one contour routine for isobars, cloud and rain edges.
- [src/features/wind/wind-session.ts](src/features/wind/wind-session.ts): wind session and controls.
- [src/features/wind/wind-deck.ts](src/features/wind/wind-deck.ts): deck.gl particles (`WindParticleLayer`), map-plane barbs and labels.
- [src/features/wind/wind-barbs-atlas.ts](src/features/wind/wind-barbs-atlas.ts): 0–280 kt hemisphere atlas plus dynamic icons.
- [src/features/map/map-controller.ts](src/features/map/map-controller.ts) `MapCamera.timeZone()`: the map clock is the open point's or map centre's civil IANA zone (`tz-lookup`, loaded after startup; the nautical longitude zone offshore), or the browser zone until the camera follows a place. Each opened point and settled camera move resolves the zone; a failed lookup uses UTC. The timeline, status line and horizon notice take each instant's own offset, so DST days group correctly.
- [src/features/timeline/timeline-controller.ts](src/features/timeline/timeline-controller.ts): routes timeline input; the view, folded-night [hour scale](src/features/timeline/hour-scale.ts), gesture and frame window each have their own module beside it.
- [src/features/point/point-session.ts](src/features/point/point-session.ts): progressive point series, the card's values, and the Windgram rendered at idle. [point-card.tsx](src/features/point/point-card.tsx) draws the card; [point-anchor.ts](src/features/point/point-anchor.ts) keeps it beside the point on desktop.
- [src/features/controls/field-row.tsx](src/features/controls/field-row.tsx): the Field row, ⋯, peek and the wind chip; [field-overlays.ts](src/features/controls/field-overlays.ts) holds each Field's row toggles and the shared ⋯ switches. [src/app/dismiss-stack.ts](src/app/dismiss-stack.ts): one stack for every popover and hover layer, closed by Escape or a press outside.
- [src/features/lift-map/map-readout.ts](src/features/lift-map/map-readout.ts) and [map-reticle.ts](src/features/lift-map/map-reticle.ts): the value under a hovering mouse, and the touch reticle.
- [src/features/sites/sites-layer.ts](src/features/sites/sites-layer.ts): flying-site POIs, click snapping and launch search; [data and licences](src/features/sites/README.md).
- [src/features/location/location-controller.ts](src/features/location/location-controller.ts): geolocation and marker lifetime.
- [src/features/route/](src/features/route/route-planner.tsx): the route planner, loaded when a route opens: the editor ([route-editor.ts](src/features/route/route-editor.ts), [ADR 0005](../../docs/decisions/0005-route-editor-is-custom.md)), the pure model ([route-model.ts](src/features/route/route-model.ts)), forecast samples ([route-forecast.ts](src/features/route/route-forecast.ts)), DEM ground ([route-ground.ts](src/features/route/route-ground.ts)), the strip and profile, and exports in their own chunk ([route-export.ts](src/features/route/route-export.ts)). [route-wiring.ts](src/app/route-wiring.ts) opens it and keeps `route=` in the URL.
- [src/features/navigation/url-state.ts](src/features/navigation/url-state.ts): shared map URL parsing and serialization.
- [index.html](index.html): application shell.
- [package.json](package.json): Vite scripts.

Ordinary UI is Preact/TSX. MapLibre owns `#map` descendants; the compact
timeline and wind controls are imperative islands mounted into stable hosts.
Controllers own async work and resources; components receive readonly store
values and typed commands. URL/history behavior is tested through
`url-state.test.ts`; controller policy is tested in Node without a browser.

To change a control, update its store intent, command and component; leave the
graphics engine alone. To add a map layer group, implement `MapChannel` and add
it to the root's channel list, which updates, clears and destroys every channel.
A group that loads forecast data must show the hour the raster shows: follow
`syncSky` in [display-ops.ts](src/app/display-ops.ts) (or the overlays'
`beforeReveal` hook) and charge large retained data to the shared
`PreparationBudget`;
to add a theme, see [src/themes/README.md](src/themes/README.md). To add a behavior, use the existing client/contracts
types and publish through the owning feature controller.
