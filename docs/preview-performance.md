# Preview timeline performance

`pnpm bench:scrub --url <preview>` steps the hour on a live preview and reports,
for each press, the requests it started and the milliseconds until each traced
layer (the map layer, `wind`, `clouds`, `isobars`, `rain`, `conv-lines`) was
painted for the hour selected. Every `av:uploaded` mark is followed by
`av:painted` two animation frames later, about when it reaches the screen (later
in a background tab).

With `--gestures` it then drags the map away, zooms in, zooms out and drags
back, and reports per gesture the forecast requests by chunk kind, the hours
they covered, the time from the gesture's start until each layer painted, and
any layer that lost its picture (`av:cleared`). A gesture ends when the camera
stops (`av:settled`) and requests go quiet. `?perf=1` shows first picture, the
paint times, requests and cleared layers after the last move, long tasks and
p95 frame time on the page, for a real device.

## 3 December 2026 pan and zoom

A pan past the loaded box, or a zoom past a 25% scale change, dropped all 40
hours' mosaics and warmed them again one at a time. Wind cleared on leaving its
box, lines hid and reloaded in the background, and nothing loaded until
`moveend`. Views are now snapped and the last two stay parked, wind and lines
stay until the same hour is ready for the new view, the horizon warms in
parallel, and loads start when a pan pauses
([budgets](serving-budgets.md)).

`bench:scrub --gestures`, headless SwiftShader, GFS over Virginia with barbs and
lines, both builds served from one machine against production data. Requests
are forecast data requests.

| Gesture | Before | After |
| --- | --- | --- |
| Pan away | 92 requests, 40 hours | 20, 10 hours |
| Zoom in one level | 103 | 99 |
| Zoom back out | 110 | 0 |
| Pan back | 244 | 0 |

After, wind and lines report no `av:cleared` on any gesture; the build before
has no such mark to compare. p95 frame time while the input ran (183–400 ms
before, 183–300 ms after, software GL) did not move beyond run-to-run noise.
Memory was not measured; parked views give way before the current view's loads
are refused.

## 2 December 2026 sky warming

Clouds and isobars read `/samples`, about 80 R2 ranges for one hour of the
sample grid: 1.7 s cold at the API, and 1.2–4 s in the browser behind other
forecast reads. Warming asked for one hour at a time, and every hour step
aborted the request for the next hour and started over. It now keeps three
requests in flight, starts with the selection instead of after it draws, and lets
requests in flight finish across steps. Drawing an hour costs 7–18 ms
(headless), so it stays on the selection.

`bench:scrub`, GFS with clouds and isobars, each run at a new view so `/samples`
is cold at the API:

| | Steps 3.5 s apart | Fast presses 150 ms apart |
| --- | --- | --- |
| Before (3 views) | sky up to 2.7 s after lift on 4 of 18 steps | sky missing on 2–3 of 6 presses, up to 2.3 s late on the last |
| After (3 views) | sky with lift on every step | sky with lift on every press |

## 2 December 2026 hidden Field

`bench:scrub`, headless SwiftShader, GFS over Virginia with barbs (`field=0`):
production after #201 against this change on a local build reading the
production API. Steps are 3.5 s apart, fast presses 150 ms apart.

| | Requests per step | Wind painted after the key |
| --- | ---: | ---: |
| Before | 8 (the hidden Field's lift) | 590–760 ms; nothing during a fast scrub |
| After | 0 | 130–300 ms, every fast press |

With HRRR and convergence lines, a hidden Field costs 2 requests per step (the
lines' own convergence hour). The Field shown is unchanged: wind and lift paint
together.

## 29 November 2026 forecast bytes

`pnpm bytes --url <preview> [--view default|gfs-alps|icon-alps]` loads the map
at full render quality and reports forecast requests and bytes by kind, on the
wire and decoded, in four phases: until the first forecast is presented, until
no API request has started or finished for 5 seconds (at most 60 seconds after
first paint, reported as `settled: false`), three time steps, and one pan.
Browser-cache hits count separately as `cached`. On a settled map it also counts
WebGL draw calls per second. `--max <phase>=<bytes>`,
`--max-requests <phase>=<count>` and `--max-draws <per second>` fail the run
over a limit. Runs before 30 November 2026 counted a fixed 12-second load, so
their totals depend on connection speed.

Production before this change, default global GFS view, 1440 × 900, measured
29 November 2026:

| Phase | Kind | Requests | Wire | Decoded |
| --- | --- | ---: | ---: | ---: |
| Load | wind overview | 22 | 14.6 MB | 14.6 MB |
| Load | `/samples` | 13 | 35 KB | 1.83 MB |
| Load | raster tiles | 202 | 0.38 MB | 0.38 MB |
| Load | frame descriptors | 21 | 62 KB | 180 KB |
| Three steps | wind overview | 30 | 19.9 MB | 19.9 MB |
| Three steps | `/samples` | 6 | 6 KB | 0.85 MB |
| Three steps | raster tiles | 123 | 0.23 MB | 0.23 MB |
| One pan | raster tiles | 94 | 0.24 MB | 0.24 MB |
| One pan | `/samples` | 7 | 20 KB | 0.98 MB |

JavaScript heap after the run was 123 MB. Wind overview chunks were 97% of the
wire bytes, and they travelled uncompressed.

Three changes address that:

- An overview level now stores one chunk for each tile and wind height: `i16`
  u and v planes at 0.01 m/s and a status plane, 5,120 bytes, where a tile
  used to carry all twelve heights as `f32` in 110,592 bytes. The client
  fetches the height it draws, so one height costs 21.6 times fewer bytes
  before compression, and a height change fetches that height only.
- The API marks `200` map-data chunk responses for gzip on send. The mark is
  applied after the Worker's cache lookup, because a response stored in the
  Cache API with the header is compressed a second time on a hit.
- Sky sample boxes snap outward to a power-of-two degree lattice, so a field
  found by its key always covers the view and repeated requests are identical.
  `/samples` already compresses to a few tens of kilobytes on the wire, so it
  keeps its JSON route.

Preparing the 128 × 128 wind lattice from a GFS overview took 8.6 ms at the
median and 13.6 ms at p95 (Node 22, fixture data, 40 runs). On a regular
lat/lon grid the lattice columns and rows map to grid cells independently, so
the per-axis work now runs once per preparation: 3.7 ms median, 4.0 ms p95,
with the same bytes as point sampling. Native-detail preparation is unchanged
at about 47 ms in 4 ms slices.

## 17 November 2026 regression repair

PR #127 (`1d209eb`) made a settled overview write its opacity during every map
render. MapLibre schedules a style/source update for that public setter even
when the value is unchanged. Its synchronous image-source notifications also
reentered image installation before ownership had transferred.

Overview source notifications now coalesce after installation. Settled images
and unchanged opacity leave the map alone. Preparation wakes on useful work,
selection, budget release and lifecycle events. Wind admission reads the
selected source's horizon estimate, retains a pan margin, and admits a usable
selected overview when the whole horizon exceeds capacity. Numeric-cache
pressure waits for numeric capacity; speculative work preserves the display.
Same-frame viewport replacements compare image identity, and a native image
that cannot obtain display memory leaves its preview visible. Real capacity
release resumes deferred display and expands a constrained native horizon.

Regression tests exercise the real raster overlay and overview together:

| Check | PR #127 | Repaired |
| --- | ---: | ---: |
| Paint-property writes in 120 settled render/idle pairs | 240 | 0 |
| Preparation-budget checks in those pairs | 480 | 0 |
| Nested image updates with synchronous source events | 2 | 0 |
| Source memory-accounting calls per admission query, 40 prepared times | 41 | 1 |

The source-event fixture caps recursion to keep the failing test bounded.
These are operation counts. Browser frame times and GPU pixel behavior remain
release checks. The original patch environment could not open its local page.
A later local preview of this revision, against production GFS build
`20261117T002820Z-7a0954c0-dddc-46ce-a131-78a60c0c9f3d` at latitude 0,
longitude -10.8614, zoom about 1, opacity 0.5, and hybrid wind, reached
preview and wind readiness 40/40. Day changes and playback stayed responsive
and settled on the selected frame. Pixel capture, regional benchmarks, and
physical devices were not run. The live merged page reproduced preparation
stalls, capacity errors, a blank map and unresponsive controls.

## Bundle caps

[Preview build checks](../apps/preview/vite.config.ts) cap three gzip totals. The
entry chunk (services and the first discovery request, started before the map bundle
loads; it may not include MapLibre GL) is capped at **83,000 B**, mostly `zod` and
`@av/client`. The first forecast (entry plus the dynamically imported app: MapLibre GL,
DEM/OpenFreeMap soaring basemap, raster previews, numeric wind, and the pinned
`@deck.gl/*`/`@luma.gl/*` renderer set) is capped at **739,000 B**. The lazy chunks
together (the on-demand `@av/windgram` renderer and wind controls, and the route planner)
are capped at **136,000 B**. The same three groups cap the CSS they import at
**9,850 B**, **22,100 B** and **3,300 B**. On 3 December 2026, after the design-system
checks, they measured 82,494 B, 738,425 B and 134,701 B of JavaScript and 9,747 B,
21,966 B and 3,231 B of CSS.

## Render quality and readiness marks

Automated browsers draw wind with the reduced particle profile; the page's
`?renderQuality=full` selects the production profile. The preview marks each
selection with [`traceMark`](../apps/preview/src/platform/trace.ts)
(`av:requested`, `av:metadata-ready`, `av:bytes-ready`, `av:prepared`,
`av:uploaded`, `av:painted`, `av:presented`, `av:settled` when the camera stops,
`av:cleared` when a layer loses its picture).
