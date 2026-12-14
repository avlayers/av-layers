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
the panel's chunk (10.6 KB gzip). The button and its wiring added 128 B gzip to the entry group
(82,517 B) and 1,317 B to the first-forecast group (741,725 B); the lazy
group grew by 10,793 B and lazy CSS by 1,370 B. The worker is 8.5 KB gzip and
precaches 44 files, 1.09 MB gzip, on the first download.

Registering the worker and keeping it current load in a chunk of their own,
only on a device with packs; with it the first-forecast group is 741,751 B.
The marks on the map, the merged shading, the list's order and facts and the
frame-pack download bring the lazy group to 162,018 B. The map shown apart
from the forecasts, in each row and in the estimate, and routes stored across a grid's seam bring it to
162,762 B (cap 163,500) and the lazy CSS to 6,312 B (cap 6,400). Later work
brought the lazy group to 164,082 B; reading a run's series copy window by
window, with the frame-pack path kept as its fallback, brings it to 164,831 B,
and failing a request that stalls, where it used to hang, to 165,101 B (cap 165,500).

Launch search rows show a launch wing that takes the map's wind marks for the
hour on screen, read from the marks the map already holds: 475 B gzip on the
first-forecast group (742,922 B with the faster startup, cap 743,000) and 106 B on the entry CSS
(10,531 B, cap 10,550; first-forecast CSS 13,762 B, cap 13,800). No request,
and one lookup per row while the box is open.

The front-end audit moved the Windgram's styles from strings in its JavaScript
to CSS files in the `features` layer: the lazy group fell to 159,637 B (cap 160,500)
and the lazy CSS rose to 11,001 B (cap 11,100). Safe-area insets, forced-colors
outlines and CSS lowered to the browser floor bring the entry CSS to 10,631 B
(cap 10,700) and the first-forecast CSS to 13,860 B (cap 13,900); the first-forecast
group is 741,713 B. The product audit's net climb, offline and route fixes, the shared pilot ceiling, the card's
star rating and the native-detail hazard rule bring the first-forecast group to 743,727 B, its CSS to 13,908 B and
the lazy group to 162,217 B. Download for offline in ⋯ and the point card's verdict line and day strip bring the
entry CSS to 11,118 B (cap 11,200), the first-forecast group to 745,006 B (cap 745,100), its CSS to 14,369 B
(cap 14,400), the lazy group to 162,236 B (cap 162,300) and the lazy CSS to 10,995 B (cap 11,050). The first review
round's fixes (credits timing, launch elevation, task-export progress) bring the entry CSS to 11,137 B, the
first-forecast group to 745,272 B (cap 745,400), its CSS to 14,388 B and the lazy group to 162,561 B (cap 162,650).
Merged with main's full-screen Windgram, layout-shift fixes and north compass, the entry is 83,317 B, the entry CSS
11,420 B (cap 11,500), the first-forecast group 745,938 B (cap 746,050), its CSS 14,693 B (cap 14,800), the lazy
group 162,820 B (cap 162,950) and the lazy CSS 11,097 B (cap 11,200). Merged with main's one-rail week slider and its
XC stars and the phone full-screen Windgram, the entry is 83,321 B, the entry CSS 11,450 B, the first-forecast group
746,264 B (cap 746,400), its CSS 14,149 B (cap 14,250: the day cards' styles left with them), the lazy group 163,510 B
(cap 163,650) and the lazy CSS 11,233 B (cap 11,300); the MapLibre worker stays 146,670 B (cap 147,000).
The second convergence audit's map fixes (nearest status at native detail, the peak readout, line halving and the
Convergence help) bring the first-forecast group to 746,787 B (cap 746,900), the entry to 83,312 B and the lazy group
to 163,470 B. Saved places with the chart theme and the offline cues: the entry is 83,340 B (cap 83,450),
the entry CSS 11,684 B (cap 12,500), the first-forecast group 751,040 B (cap 751,300), its CSS 14,447 B (cap 15,300),
the lazy group 167,629 B (cap 167,850) and the lazy CSS 12,724 B (cap 13,600).
The online series warmer, in its own lazy chunk, measures entry 83,451 B (cap 85,000), first-forecast 751,789 B
(cap 756,000) and lazy 169,799 B (cap 172,000). CSS is 11,684 B, 14,447 B and 12,724 B (caps 13,000, 16,000 and
14,500). The MapLibre worker stays 146,670 B (cap 148,000) and the service worker 9,228 B (cap 10,000).
Signed route clearance and the full-resolution check of borderline convergence lines measure, in CI, entry 84,493 B,
first-forecast 756,391 B (cap 758,000) and lazy 172,003 B (cap 173,000).
Route ground speed by the wind triangle, after its third review (columns read again at their retimed hours, the hour
row flown from the profile's own start, the badge on the stretch that loses the most time), measures lazy 183,489 B
(cap 183,600, up from 183,400) with first-forecast 757,976 B under its unchanged 758,000 B cap.
Contract schemas on `zod/mini` measure entry 68,899 B (cap 69,500), first-forecast 742,328 B (cap 743,000) and,
with the route and packs changes, lazy 183,768 B (cap 183,800).
Launch fit reading the launch gust (#309) measures first-forecast 742,662 B (cap 743,000) and lazy 183,745 B (cap
183,800).
The Meteogram point view measures first-forecast 743,310 B (cap 743,400) and, with its chart loaded on first use,
lazy 193,612 B (cap 193,700) and lazy CSS 15,316 B (cap 15,400).
Its rework over the whole run measures lazy 194,367 B (194,419 B in CI, cap 194,500) and lazy CSS 15,322 B.
Its conventional layout (weather symbols, temperature over precipitation bars, cloud rows, wind barbs) took lazy from
196,191 B to 195,309 B and lazy CSS to 15,253 B.
Every launch in view reading its gust from the map (#330 PR 1) measures first-forecast 744,170 B (cap 744,250) and,
with the read in its own lazy chunk, lazy 195,015 B (cap 195,100). Its review fixes, moving the read's bookkeeping
and the `av:launches` report into that chunk, measure first-forecast 743,993 B (cap 744,080) and lazy 195,448 B (cap 195,530).
Review 2 (native-cell reads, the gust cache cleared with the map's) measures first-forecast 744,004 B (cap 744,090) and lazy 195,414 B (cap 195,500).
Merged with #343 and #344 it measures first-forecast 744,808 B (cap 744,900) and lazy 196,191 B (cap 196,350).
GFS outlook change marks (#334 item 1) measure first-forecast 744,951 B (cap 745,050) and lazy 198,272 B (cap 198,350):
only the rail's hook is eager; the previous run's read (`app/previous-stars.ts`), `outlookShifts` and the labels load
with the outlook.
Its review fixes measure first-forecast 745,034 B (cap 745,050) and lazy 198,162 B (cap 198,250): the point session
gets the previous-run reader from the rail instead of importing it, and the reader hands `outlookShifts` on with its
stars, so that code sits in the GFS-only `previous-stars` chunk and a non-GFS model never loads it.
Merged with the brighter Meteogram (#351), lazy measures 198,996 B (cap 199,100).
The jump-speed fixes (chunk cache lookups by URL, a cancelled chunk read giving way to a new one, stale wind and rain
warm-ups stopped on a new hour, stars detail ahead of background loads) measure first-forecast 747,341 B with main through #363 (cap 747,360).
`AV_BUNDLE_REPORT=1 pnpm --filter @av/preview build` prints the measured sizes.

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

New runs download 4 s after the first forecast is drawn, and again when the
app returns to the front 30 minutes or more after the last check: 6 to 16
requests at a time, as many as raise throughput, at low fetch priority, past the worker, and not at all on
Save-Data, 2G or cellular connections (Chromium on Android reports cellular): there a new star only lists its pack, and the
pilot's Download or Retry fetches. The device serves, of each model, the newest run every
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
panel). The HTML preloads only the first forecast's chunks; the rest load on use.
The service worker has its own cap; only devices that hold a pack load it.

## Render quality and readiness marks

Automated browsers draw wind with the reduced particle profile; the page's
`?renderQuality=full` selects the production profile. The preview marks each
selection with [`traceMark`](../apps/preview/src/platform/trace.ts)
(`av:requested`, `av:metadata-ready`, `av:bytes-ready`, `av:prepared`,
`av:uploaded`, `av:painted`, `av:presented`, `av:settled` when the camera stops,
`av:cleared` when a layer loses its picture). `av:launches` marks when launch fit
marks settle for a new hour or a new wait for the map gust: `{ visible, fitFinal,
msToFinal }`, the launches in view with wind sectors, those whose mark is final,
and the ms since the hour changed; dev builds add `demotions`, the `/samples`
gusts above their map read, which must stay 0.

The scrub benchmark pairs each layer’s paints by build, frame and requested
generation within each input interval. Marks also record the loaded view. A superseded hour has no paint time.
