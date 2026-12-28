# Preview timeline performance

Benchmarks, offline-pack sizing, bundle caps, and render trace marks for
`@av/preview`.

## Benchmark commands

- **Scrub & gestures**: `pnpm bench:scrub --url <preview> [--profile full|reduced]`
  (or `--fixture`) steps hours at full wind particle quality by default and
  reports requests started and ms to `av:painted` per layer (the Field, `ridge`,
  `xc-distance`, `wind`, `clouds`, `isobars`, `rain`, `conv-lines`). `--gestures` adds pan away, zoom
  in, zoom out, and pan back, reporting requests by kind, paint latency, and
  `av:cleared`.
- **Wind stage timing** ([span order](research/native-wind.md)): dev builds with
  `benchObserver` add `windStages`
  (`cache`: `grid`/`decoded`/`miss`, `requestMs`, `waitMs`, `installMs`,
  `loadMs`, `decodeMs`, `prepareMs`, `gridMs`, `drawMs`). Compare software and
  hardware GL renderers separately.
- **Forecast bytes**: `pnpm bytes --url <preview> [--view default|gfs-alps|icon-alps]`
  measures wire/decoded bytes, requests, and settled WebGL draw calls/s across
  first forecast, settle (5 s idle, 60 s cap), three steps, and one pan. Gate
  regressions with `--max <phase>=<bytes>`, `--max-requests <phase>=<count>`,
  and `--max-draws <per-second>`.
- **Live overlay**: append `?perf=1` on a real device for first picture, paint
  times, requests, cleared layers, final launch fits, long tasks, and p95 frame
  time.

## Bundle caps

[apps/preview/vite.config.ts](../apps/preview/vite.config.ts) caps gzip JS and
CSS per chunk group. `AV_BUNDLE_REPORT=1 pnpm --filter @av/preview build` prints
measured bytes and caps in the build log and CI summary. The full precache
includes both shells and all their assets. The worker subtotal counts scripts
inside that precache. Both are reported without a cap. Moving a cap
requires a dedicated PR that names its reason and the measured bytes.

## Render quality and trace marks

Automated browsers default to reduced wind particles; pass `?renderQuality=full`
for production quality. [`traceMark`](../apps/preview/src/platform/trace.ts)
emits `av:requested`, `av:metadata-ready`, `av:bytes-ready`, `av:prepared`,
`av:uploaded`, `av:painted` (first deck.gl draw for wind; 2 rAFs after upload
for other layers), `av:presented`, `av:settled`, `av:cleared`, and `av:launches`
(`{ visible, fitFinal, pending, unsupported, msToFinal }`, plus dev `demotions`,
which must stay 0).

Pair `av:route-suggest` with `options` or `failed` by `detail.estimate`.
Pair `av:route-edit` with `shell`, `columns`, `terrain`, `hazards`, `profile`
and `checked` or `incomplete` by `detail.selection`. A new edit supersedes the
previous selection. `columns` marks a chart draw with forecast values. The first
`profile` can precede parent warnings. Check the separate `hours`, `scenarios`
and `winds` marks for other departures, alternatives and wind barbs.

### Auto pans

Keep wind preparation behind Auto. In [#1294](https://github.com/avlayers/av-layers/issues/1294)
the trial saved 123–186 ms of wind latency on an uncovered Colorado pan,
but left almost the entire slow centre check in the way. On the second normal
pair final launch fits took 113 ms longer. Rejecting the held run wasted three
reads on a weak link. The small sample cannot rule out slowing the winner.

At `7c767314`, start with `pnpm bench:scrub --url <preview> --gestures` on
Colorado RRFS 2026-12-20 06Z f008 (`20261220T085713Z-7d67d370-9cfd-4575-ab70-13897d5a8d0b`).
The script steps hours before panning. To compare Auto with current runs, open
fresh contexts at `?model=auto&lat=39.75&lon=-105.25&z=8&ref=agl&wheight=surface&renderQuality=full&benchObserver&t=2026-12-21T14:00:00.000Z`.
Chrome 159, 1280 × 800 at 1×, public API at 625,000 B/s and 100 ms via CDP.
After final fits, drag from (550, 380) in 12 steps, hold 240 ms and release.
Go right 88 px and back, then 425 px to −106.4173° and back. Repeat the
large pair in reverse test order. In Virginia start at 38.65°, −78.50°
and use 425 px to −79.6673°. Delay each Auto sample by 2,600 ms for slow runs.

- A runs current Auto. B locally starts one private wind source on uncovered
  move-end alongside Auto, for the held build and selected hour only. Skip
  device builds, constrained links, expired runs, covered parked jobs and
  blocked admission. Abort on motion or mismatch. Adopt only on confirmation
  of build, frame, bounds, height and reference. Then allow normal publication
  and warming. The trial prepared surface overviews. Both runs drew native wind when GFS won.
- Colorado held RRFS f014 (`20261221T033155Z-4eeba49e-be01-4a69-920d-db4a4050c7a4`).
  Rejecting its sample locally selected GFS f014 (`20261221T043154Z-50929c2c-301d-4f08-ab13-ce0c25c4ffe8`).
  Virginia crossed from WRF-VA-1km f026 (`20261220T125502Z-4915ca8e-8ff8-4e4c-b6c6-19f470d25952`)
  to HRDPS f014 (`20261221T034148Z-1f1b96fa-dc9b-48b6-93f8-576132997ae8`).
  Both changes reversed on return.

Each cell is one round trip in ms, **out / back**, from settle to the winning
wind draw or to final fits in the sites layer. Zero means already covered.
Fits require no pending checks or samples. They can precede the trail draw.

| Drag | Wind A | Wind B | Fits A | Fits B |
|---|---:|---:|---:|---:|
| Colorado 88 | 0 / 0 | 0 / 0 | 196 / 187 | 135 / 221 |
| 88 slow | 0 / 0 | 0 / 0 | 2,715 / 2,718 | 2,720 / 2,722 |
| Colorado 425 | 368 / 201 | 182 / 201 | 873 / 184 | 729 / 185 |
| Repeat | 282 / 132 | 159 / 134 | 709 / 120 | 822 / 118 |
| 425 slow | 2,869 / 3,017 | 2,736 / 3,018 | 3,039 / 3,009 | 2,912 / 3,012 |
| Slow repeat | 2,877 / 2,735 | 2,736 / 2,732 | 3,049 / 2,719 | 2,893 / 2,723 |
| Virginia 425 | 1,065 / 187 | 900 / 154 | 2,007 / 786 | 1,541 / 743 |
| Virginia slow | 3,874 / 2,851 | 3,719 / 2,755 | 5,064 / 3,442 | 4,358 / 3,342 |
| Colorado rejected | 1,431 / 150 | 1,252 / 152 | 1,898 / 736 | 1,625 / 739 |
| Colorado device replay | 57 / 23 | 52 / 37 | 615 / 14 | 594 / 17 |

Pinned RRFS covered 88 px throughout. At 425 px wind took 58 / 0 and 55 / 0 ms,
fits 709 / 0 and 726 / 0 ms. Pinning skips the delayed sample. For device replay,
serve recorded Colorado API responses with `x-av-device: 1` and fail cache misses
offline. B skipped preparation. This isolates the device path from pack installation.

On the four Colorado outbound 425 px wins, three selected-hour requests
(12,325–12,375 B including headers) moved ahead alongside one sample and
two rain reads. The same tiles served the winner once. On rejection these
were three extra requests (12,332 B), alongside four other requests. Virginia
discarded cached work both ways with zero extra reads. Every post-settle wind
install matched the winner. Fits, hazards and gusts matched by launch across
each pair. Colorado had 40–45 final readings. Virginia had eight on HRDPS
and four plus four unsupported on WRF.

## Offline packs

[Each pack](../apps/preview/src/features/packs/packs.ts) covers a framed area
(up to 250 km per side), one of the eight most recently saved launches or
the route marked Offline. [ADR 0006](decisions/0006-service-worker.md)
covers worker registration and updates.

- **Forecasts**: up to three finest overlapping models plus the finest available global model (remaining run
  hours of fine cells, lift/scalar pyramids, wind overviews fitting <= 64 tiles,
  native wind in boxes extending 0.06° of latitude around saved launches and turnpoints).
- **Map & points**: basemap to z13 (<= 2,500 tiles), Mapterhorn terrain to z10,
  launches, airspace when published, saved point forecasts, precomputed XC reach
  tiles (`xc/0/0/0` overview and intersecting `xc/5/{x}/{y}` detail tiles), and
  up to 512 compressed route packs (32 MiB) per run. Route packs include point
  forecasts for up to 12 unique turnpoints. Satellite imagery, Ridge tiles,
  route suggestions, and Wave transects need the network.
  [Ridge sizing](research/ridge-pack.md) measures terrain bytes and edge coverage.

[Route terrain](research/route-terrain.md) compares crest heights and bytes at three zooms.

### Map data measurements

`pnpm pack:size --bbox west,south,east,north` samples five frames per model and
scales to the full run.
`--frames 0` reads every mapped frame. The table covers map data on a 100 km
box before on-device compression. Rows marked † were re-measured on 2026-12-18
with `wind-gust-10m` (Front Range box `-105.9,39.55,-104.73,40.45`, Alps box
`6.4,45.5,7.7,46.4`); the Southern Alps row predates gusts and the 72 h NZ run.

| Box | Model | Hours | Requests | Wire (gzip) | Stored raw |
| --- | --- | ---: | ---: | ---: | ---: |
| Colorado Front Range † | RRFS (3 km) | 84 | 10,416 | 27.5 MB | 113 MB |
| Colorado Front Range † | GFS | 72 | 6,696 | 15.7 MB | 76 MB |
| Colorado Front Range † | HRDPS | 48 | 1,200 | 3.2 MB | 18 MB |
| Southern Alps | WRF-NZ (1.5 km) | 48 | | 14.7 MB | 51 MB |
| Alps † | ICON-EU | 72 | 9,576 | 27.6 MB | 114 MB |

- **Basemap & terrain**: ~3.7 KB/vector tile, ~165 KB/terrain tile (60 km square
  Mapterhorn z10: 9.9 MB Alps, 8.7 MB Queenstown). See the
  [self-hosted basemap study](research/pack-basemap.md) for vector counts and refresh costs.
- After forecasts, [sync](../apps/preview/src/features/packs/pack-download.ts)
  checks stored terrain in four lanes. In desktop Chromium 156, checking
  66 WebPs (10,074,532 bytes) took 86.7 ms median with zero terrain requests.
  Sync tries a tile up to three times and writes only a validated replacement.
  Failed repair marks every area sharing that tile incomplete and keeps held
  forecasts available ([#1501](https://github.com/avlayers/av-layers/issues/1501)).
- **Warm reload**: 665 ms with pack vs 865 ms without worker (fixture, headless
  Chromium; see [`pnpm smoke:packs`](development.md#tests-and-builds)).
- **Refresh policy.** The [map](../apps/preview/src/app/pack-wiring.ts) checks
  4 s after first paint and on return after 30 min. Automatic transfers require
  [detected Wi-Fi](../apps/preview/src/platform/network.ts) by default.
  **Any network** also allows cellular. Offline, Save-Data and 2G pause both.
  **Manual** waits for a press. A browser that hides the link type offers only
  Manual and Any network.
- **Download pool** ([pack-pool.ts](../apps/preview/src/features/packs/pack-pool.ts)):
  starts at 12 lanes (bounds 6–16), widens by 2 while throughput rises >= 10%,
  batches series requests to 512 KiB (frame packs 256 KiB), and falls back to
  frame-by-frame on refusal. Fresh ICON-EU series download: 37.5 s → 10.8 s
  (8 → 17 req/s); 240 fine chunks: 8.1–8.5 s → 4.7–5.2 s.
