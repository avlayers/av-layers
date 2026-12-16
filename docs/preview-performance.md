# Preview timeline performance

`pnpm bench:scrub --url <preview> [--profile full|reduced]` (or `--fixture`
against the local offline fixture) steps the hour on a preview at full wind
particle quality by default (`--profile reduced` runs the reduced automation
profile) and reports, for each press, the requests it started and the
milliseconds until each traced layer (the map layer, `wind`, `clouds`,
`isobars`, `rain`, `conv-lines`) was painted for the hour selected. The JSON
report records the effective wind particle count, trail and prewarm steps,
device profile, GL renderer, in-flight request quiet status, and final selected
hour paint verification. Wind marks `av:painted` on the first successful
deck.gl draw of the installed field. Other layers mark `av:painted` two
animation frames after `av:uploaded`.

Development builds with `benchObserver` also report `windStages` for each
matching draw. At a fixed height, `cache` records the active source’s state
at the press (`grid`, `decoded`, or `miss`). A new source can fill from the
shared cache without a network request. `requestMs` runs from the press to selection,
`waitMs` from selection to the start of field installation, and `installMs`
through `av:uploaded`. `loadMs` includes chunk decode (`decodeMs`).
`prepareMs` counts grid work still pending at the press, `gridMs` the whole
assembly. `drawMs` runs from installation to deck.gl
acknowledgement and includes CPU submission of texture uploads and particle
prewarm. Compare software and physical renderers separately.

With `--gestures` it then drags the map away, zooms in, zooms out and drags
back, and reports per gesture the forecast requests by chunk kind, the hours
they covered, the time from the gesture's start until each layer painted, and
any layer that lost its picture (`av:cleared`). A gesture ends when the camera
stops (`av:settled`) and requests go quiet. `?perf=1` shows first picture, the
paint times, requests and cleared layers after the last move, the launches
whose wind fit is final, long tasks and p95 frame time on the page, for a real device.

## 4 December 2026 offline packs

A pack is a box the pilot frames in the download panel
([packs.ts](../apps/preview/src/features/packs/packs.ts)). The eight
launches saved last get one of their own (0.5° of latitude a side), and so does the
route when Offline is switched on in the planner's Download menu. A pack
holds, for the three finest models that reach the box and the finest global
one, every remaining hour of the current run: fine cells, every lift and
scalar-field level, the wind overview levels a view of the box loads at every
height, and native wind within 0.06° of saved launches and route turnpoints.
It also holds the basemap to zoom 13 (shallower for a box whose pyramid would
pass 2,500 tiles), terrain to zoom 10 (512 px tiles), the launches, the point forecasts and
terrain of saved and lately opened launches inside it, and the route planner's
packs: the grid blocks along the route, or every block of the box, for the
days not yet over, 240 a run at most.

A visit without a pack, a saved launch or the route Offline flag runs no service
worker, downloads no precache, has no request intercepted, and does not preload
the panel's chunk. Registering the worker and keeping it current load in a chunk
of their own, only on a device with packs. On the first download the worker
precaches the app shell (44 files, 1.09 MB gzip when packs shipped).

Launch search rows show a launch wing that takes the map's wind marks for the
hour on screen, read from the marks the map already holds: no request, and one
lookup per row while the box is open.

Measured against production with `pnpm pack:size` on a 100 km box, bytes for
one whole run (wire is gzip as the app fetches it; stored is before the
per-chunk deflate the device applies, which keeps about 30%):

| Box | Model | Hours | Requests | Wire | Stored raw |
| --- | --- | ---: | ---: | ---: | ---: |
| Colorado Front Range | RRFS (3 km) | 84 | 6,132 | 33.3 MB | 101 MB |
| Colorado Front Range | GFS | 40 | 2,240 | 5.6 MB | 24 MB |
| Colorado Front Range | HRDPS (box at its edge) | 32 | 288 | 0.3 MB | 3 MB |
| Southern Alps | WRF-NZ (1.5 km) | 48 | | 14.7 MB | 51 MB |
| Alps | ICON-EU | 40 | | 15 MB | |

Native wind for the whole Southern Alps box would add 19.5 MB to WRF-NZ, so a
pack holds it only near saved launches and along the saved route. Holding
every wind overview level took RRFS to 50.6 MB; a pack holds the finest levels
that cover it in 64 tiles.

Basemap and terrain add about 3.7 KB a vector tile and 165 KB a terrain tile,
measured on a 60 km square; a box is capped at 250 km a side and 2,500 vector
tiles, inside OpenFreeMap's limit for one offline download.
Mapterhorn terrain to zoom 10 took 60 km squares from 14.9 MB to 9.9 MB (Alps)
and 12.6 MB to 8.7 MB (Queenstown) against AWS terrain to zoom 11, at the same
ground detail.

A saved launch in the Alps (46.2°N 7.1°E) takes ICON-EU and GFS: 8.5 MB and
7.9 MB on the wire for a whole 40 h run, 5,200 requests, and about 3 MB of
route packs; its 451 vector and 172 terrain tiles, about 25 MB with AWS terrain to
zoom 11, download once.
Those figures predate the gust field (#330), a sixth scalar field that packs
also download: about a sixth more field bytes.
Saved places also keep their point series: GFS's 72 frames to 168 h are
about 0.4 MB of JSON a place (233,857 B measured for its first 40 frames at
Annecy; outlook frames add about 5.4 KB each, mostly `/profile`).
Both models publish four runs a day, so eight launches refreshed on every run
would cost about 650 MB a day. Chunks are keyed by run, so packs that overlap
store and fetch them once.

On the synthetic fixture in headless Chromium, the median of three warm
reloads to the first forecast was 665 ms with a pack held and 865 ms without a
worker. `pnpm smoke:packs` prints both. With the network cut the same reload
draws the held forecast.

The app checks for new runs 4 s after first paint and on return after
30 minutes. Wi-Fi when detected requires a reported Wi-Fi connection.
Any network allows unknown and cellular links. Manual waits for a tap.
Offline, Save-Data and 2G pause automatic transfers. Download, Retry and
the route's Offline switch start explicit transfers. Cancel keeps held
runs and pauses the areas until a manual transfer. The device serves, of each model, the newest run every
pack holds, and a pack keeps that run beside its newest, so a refresh that
stops half way leaves every pack drawing. A pack framed while the others hold
an older run has no run in common with them: the run most packs hold is
served until the refresh that follows the download reaches them all. A request for something a held run lacks goes to the network
with no deadline of the worker's.

A download that the phone's lock or another app cut short goes on when the app
returns to the front. The pressed Download button shows its percent, and so does
the Offline areas row in ⋯, then a check when every area is whole or a
retry mark when one stopped short; a stopped download also marks ⋯ itself.

Download speed was bound by the device, not the network: production answered
223 chunk requests a second at four in parallel and 380 at eight (1,200
requests replayed from the live page), while a 30 MB Alpine area of 3,816
requests took 65 to 99 s. Each chunk cost a database read to see whether it
was stored and a redraw of the panel. One read per run and ten redraws a
second took the fixture download in headless Chromium from 20.7 s to 5.7 s at
eight requests in parallel. The pool
([pack-pool.ts](../apps/preview/src/features/packs/pack-pool.ts)) now starts
at 6 and adds two while each step raises the chunks finished per second by a
tenth, to 16, where production stopped gaining (510 a second at 12, 540 at
16). A step that did not pay is taken back and the count held for five
seconds. 3.1 to 4.7 s on the fixture.

5 December 2026: with requests of up to 256 KiB (frame packs, then the series
copy) the pool sat at 6 on production: a fresh icon-eu download of 290 series
requests took 37.5 s, 8 a second, having stepped to 8 once and back. The API
answered 200 fresh 240 KiB series requests in 7.5 s at 16 in parallel and
5.7 s at 24, none refused; sixteen 256 KiB responses fill one isolate's
response pool. The pool now starts at 12, still between 6 and 16: 188 fresh
series requests in 10.8 s at 10 to 16 lanes, 17 a second.

6 December 2026: a series request's time is the wait for its storage reads,
which run in parallel, not its length. 240 fresh fine chunks of icon-eu, each
240 KiB for a six-hour window, took 8.1 and 8.5 s one a request at 16 in
parallel and 4.7 and 5.2 s two a request, none refused. The app now fills a
series request to the API's 512 KiB; frame packs stay at 256 KiB. Eight
512 KiB responses fill one isolate's response pool if held together, but a
response is held only while the edge takes it: a 480 KiB body read at
16 KB/s arrived whole after 30 s, past the API's 15 s body deadline, and 160
such requests at 24 in parallel met no refusal. A series request still
refused after its tries is read frame by frame, and the copy stays in use. A planner
route pack is two storage reads and almost no computing (worker time equals
its R2 time), so a stored copy of route packs would gain nothing, and eight
planner lanes beside the forecast's only slowed the forecast (12.5 and 15.1 s
against 8.0 and 9.2 s for icon-eu).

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

[Preview build checks](../apps/preview/vite.config.ts) cap the gzip JavaScript
and CSS of three chunk groups: the entry (services and the first discovery
requests, started before the map bundle loads; mostly `zod` and `@av/client`,
without MapLibre GL), the first forecast (entry plus the dynamically imported
app: MapLibre GL, the soaring basemap, raster previews, numeric wind and the
pinned `@deck.gl/*`/`@luma.gl/*` renderer set), and the lazy chunks (the
`@av/windgram` renderer, wind controls, the route planner and the download
panel). Glide has its own lazy JS and CSS caps. The HTML preloads only the first forecast's chunks; the rest load on use.
The service worker has its own cap; only devices that hold a pack load it.

Each cap holds until a pull request of its own moves it, says why, and updates
its row below. `AV_BUNDLE_REPORT=1 pnpm --filter @av/preview build` prints each
group's measured bytes against its cap. CI's verify job builds as deploy does
and lists them, with the headroom, in its job summary (kept as long as the run's
logs). Any other change states its measured delta in its pull request.

| Group | Cap set by | Why |
| --- | --- | --- |
| Entry JS (`index.html`) | #651, 15 Dec 2026 | Reclaimed startup headroom after audit and launch link wiring |
| First-forecast JS (`index.html`) | #802, 15 Dec 2026 | Launch checks, altitude reference, cell-aligned clouds and flight windows |
| Lazy JS (`index.html`) | #802, 15 Dec 2026 | Charts, equipment zones, parent warnings and held point inventory |
| [Glide](../apps/preview/src/features/glide/README.md) JS and CSS | #818, 15 Dec 2026 | On-demand calculator, map and profile. Initial measurement 13,877 B JS and 2,582 B CSS |
| Entry CSS (`index.html`) | #651, 15 Dec 2026 | Shared app tokens and startup chrome |
| First-forecast CSS (`index.html`) | #651, 15 Dec 2026 | Stacked launch elevation header, 320 px narrow card layout, and rem font sizes |
| Lazy CSS (`index.html`) | #651, 15 Dec 2026 | Windgram, route, airspace, and offline pack styles |
| Worker | #651, 15 Dec 2026 | The MapLibre GL worker |
| Service worker (`sw.js`) | #456, 14 Dec 2026 | Cross-build offline tile and route-pack fallback for mixed-cycle packs |
| Launches Entry / First-forecast JS (`launches.html`) | #494, 14 Dec 2026 | Zero-MapLibre `/launches` directory shell, search, and site catalog |
| Launches Lazy JS (`launches.html`) | #802, 15 Dec 2026 | Chart deck, daylight comparison, parent warnings and bottom time bar |
| Launch downloads | #622 | On-demand launch pack operations, shared imports stay in the launch budget |
| Launches Entry / First-forecast CSS (`launches.html`) | #494, 14 Dec 2026 | Standalone `/launches` directory shell styles |
| Launches Lazy CSS (`launches.html`) | #494, 14 Dec 2026 | `LaunchPage`, point widgets, and Windgram chart styles |

Earlier steps are in the history of [vite.config.ts](../apps/preview/vite.config.ts)
and this file.

## Render quality and readiness marks

Automated browsers draw wind with the reduced particle profile; the page's
`?renderQuality=full` selects the production profile. The preview marks each
selection with [`traceMark`](../apps/preview/src/platform/trace.ts)
(`av:requested`, `av:metadata-ready`, `av:bytes-ready`, `av:prepared`,
`av:uploaded`, `av:painted`, `av:presented`, `av:settled` when the camera stops,
`av:cleared` when a layer loses its picture). `av:launches` marks when launch fit
marks settle for a new hour or a new wait for the map gust: `{ visible, fitFinal,
pending, unsupported, msToFinal }`, the launches in view with wind sectors, those
whose mark is final, those still awaiting samples, those unsupported by the build or
hour, and the ms since the hour changed; dev builds add `demotions`, the `/samples`
gusts above their map read, which must stay 0.

The scrub benchmark pairs each layer’s paints by build, frame and requested
generation within each input interval. Marks also record the loaded view. A superseded hour has no paint time.
