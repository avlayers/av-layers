# Preview timeline performance

Benchmarks, offline-pack sizing, bundle caps, and render trace marks for
`@av/preview`.

## Benchmark commands

- **Scrub & gestures**: `pnpm bench:scrub --url <preview> [--profile full|reduced]`
  (or `--fixture`) steps hours at full wind particle quality by default and
  reports requests started and ms to `av:painted` per layer (map, `wind`,
  `clouds`, `isobars`, `rain`, `conv-lines`). `--gestures` adds pan away, zoom
  in, zoom out, and pan back, reporting requests by kind, paint latency, and
  `av:cleared`.
- **Wind stage timing**: dev builds with `benchObserver` add `windStages`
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
inside that precache. Moving a cap
requires a dedicated PR that names its reason and the measured bytes.

## Render quality and trace marks

Automated browsers default to reduced wind particles; pass `?renderQuality=full`
for production quality. [`traceMark`](../apps/preview/src/platform/trace.ts)
emits `av:requested`, `av:metadata-ready`, `av:bytes-ready`, `av:prepared`,
`av:uploaded`, `av:painted` (first deck.gl draw for wind; 2 rAFs after upload
for other layers), `av:presented`, `av:settled`, `av:cleared`, and `av:launches`
(`{ visible, fitFinal, pending, unsupported, msToFinal }`, plus dev `demotions`,
which must stay 0).

## Offline packs

[Each pack](../apps/preview/src/features/packs/packs.ts) covers a framed area
(up to 250 km per side), one of the eight most recently saved launches or
the route marked Offline. [ADR 0006](decisions/0006-service-worker.md)
covers worker registration and updates.

- **Forecasts**: up to three finest overlapping models plus the finest available global model (remaining run
  hours of fine cells, lift/scalar pyramids, wind overviews fitting <= 64 tiles,
  native wind in boxes extending 0.06° of latitude around saved launches and turnpoints).
- **Map & points**: basemap to z13 (<= 2,500 tiles), Mapterhorn terrain to z10,
  launches, airspace when published, saved point forecasts and up to 240
  route packs per run. Route packs include point forecasts for up to 12 unique
  turnpoints. Ridge tiles and Wave transects need the network.
  [Ridge sizing](research/ridge-pack.md) measures terrain bytes and edge coverage.

### Map data measurements

`pnpm pack:size` samples five frames per model and scales to the full run.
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
- **Warm reload**: 665 ms with pack vs 865 ms without worker (fixture, headless
  Chromium; see [`pnpm smoke:packs`](development.md#tests-and-builds)).
- **Refresh policy.** The [map](../apps/preview/src/app/pack-wiring.ts) checks
  4 s after first paint and on return after 30 min. Automatic transfers require
  [detected Wi-Fi](../apps/preview/src/platform/network.ts) by default.
  **Any network** also allows cellular. Offline, Save-Data and 2G pause both.
- **Download pool** ([pack-pool.ts](../apps/preview/src/features/packs/pack-pool.ts)):
  starts at 12 lanes (bounds 6–16), widens by 2 while throughput rises >= 10%,
  batches series requests to 512 KiB (frame packs 256 KiB), and falls back to
  frame-by-frame on refusal. Fresh ICON-EU series download: 37.5 s → 10.8 s
  (8 → 17 req/s); 240 fine chunks: 8.1–8.5 s → 4.7–5.2 s.
