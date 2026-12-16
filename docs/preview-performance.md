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
measured bytes vs caps (also logged in CI verify summaries). Moving a cap
requires a dedicated PR explaining why and updating the table below.

| Group | Cap set by | Why |
| --- | --- | --- |
| Entry JS (`index.html`) | #651, 15 Dec 2026 | Reclaimed startup headroom after audit and launch link wiring |
| First-forecast JS (`index.html`) | #880, 16 Dec 2026 | Launch checks, altitude reference, cell-aligned clouds, flight windows, and NZ CFZ/MBZ legacy tile reconciliation (Linux CI: 780,069 B / 785,000 B cap) |
| Lazy JS (`index.html`) | #904, 16 Dec 2026 | Charts, equipment zones, parent warnings, held point inventory, NZ CFZ/MBZ legacy tile reconciliation, model comparison (#896), Wave mode (#901) and delayed-launch strip (#902) (Linux CI: 251,247 B / 253,000 B cap) |
| [Glide](../apps/preview/src/features/glide/README.md) JS & CSS | #900, 16 Dec 2026 | On-demand calculator, map, and profile, plus back-button history from #884 (Linux CI: 15,125 B / 15,500 B JS cap; CSS 2,705 B / 2,800 B) |
| Airspace inspector JS & CSS | #722, 16 Dec 2026 | On-demand orthographic cross-section and top-down compass ring (12,000 B JS, 1,000 B CSS) |
| Wave transect JS | #337, 16 Dec 2026 | On-demand fixed-hour mountain-wave cross-section and `/transect` reader in Route Planner Wave mode (6,500 B JS) |
| Entry CSS (`index.html`) | #894, 16 Dec 2026 | Shared app tokens and startup chrome, plus larger mobile touch targets and sunlight contrast (#895), model comparison (#896), wind-height labels (#898) and star-rating v15 (#899) (Linux CI: 14,202 B / 14,500 B cap) |
| First-forecast CSS (`index.html`) | #651, 15 Dec 2026 | Stacked launch header, 320 px narrow card, and rem font sizes |
| Lazy CSS (`index.html`) | #904, 16 Dec 2026 | Windgram, route, airspace, and offline pack styles, plus #901 Wave mode and #902 delayed-launch strip (Linux CI: 16,930 B / 17,500 B cap) |
| Worker | #651, 15 Dec 2026 | MapLibre GL worker |
| Service worker (`sw.js`) | #456, 14 Dec 2026 | Cross-build offline tile and route-pack fallback for mixed-cycle packs |
| Launches Entry / First-forecast JS (`launches.html`) | #884, 16 Dec 2026 | Zero-MapLibre `/launches` directory shell, search, `?region=` sync, and `history.back()` navigation (Linux CI: 65,041 B / 66,000 B cap) |
| Launches Lazy JS (`launches.html`) | #605, 16 Dec 2026 | Chart deck, daylight comparison, parent warnings, bottom time bar, NZ CFZ/MBZ legacy tile reconciliation, #895-#900 point-card features, and headless `forecast-controller.ts` extraction (+2.1 KB gzip for discriminated state machine + hook boundary; local: 148,874 B / 149,500 B cap) |
| Launch downloads | #894, 16 Dec 2026 | On-demand launch pack operations, plus the #897 iOS tab warning (Linux CI: 18,162 B / 18,500 B cap) |
| Launches Entry / First-forecast CSS (`launches.html`) | #494, 14 Dec 2026 | Standalone `/launches` directory shell styles |
| Launches Lazy CSS (`launches.html`) | #894, 16 Dec 2026 | `LaunchPage`, point widgets, and Windgram chart styles, plus #895-#900 touch targets, contrast and comparison styles (Linux CI: 12,776 B / 13,000 B cap) |

## Render quality and trace marks

Automated browsers default to reduced wind particles; pass `?renderQuality=full`
for production quality. [`traceMark`](../apps/preview/src/platform/trace.ts)
emits `av:requested`, `av:metadata-ready`, `av:bytes-ready`, `av:prepared`,
`av:uploaded`, `av:painted` (first deck.gl draw for wind; 2 rAFs after upload
for other layers), `av:presented`, `av:settled`, `av:cleared`, and `av:launches`
(`{ visible, fitFinal, pending, unsupported, msToFinal }`, plus dev `demotions`,
which must stay 0).

## Offline packs (4–6 Dec 2026)

A pack ([packs.ts](../apps/preview/src/features/packs/packs.ts)) stores one
framed area (<= 250 km/side), the 8 most recently saved launches (0.5° boxes),
or an Offline-enabled route (service-worker lifecycle in
[ADR 0006](decisions/0006-service-worker.md)):

- **Forecasts**: 3 finest covering models + finest global model (remaining run
  hours of fine cells, lift/scalar pyramids, wind overviews fitting <= 64 tiles,
  native wind within 0.06° of saved launches/turnpoints).
- **Map & points**: basemap to z13 (<= 2,500 tiles), Mapterhorn terrain to z10,
  launches, saved point forecasts (~0.4 MB/place for 72-frame GFS), and <= 240
  route packs/run.

Measured with `pnpm pack:size` on a 100 km box (before ~70% on-device deflate
and before adding `wind-gust-10m`, which adds ~1/6 field bytes):

| Box | Model | Hours | Requests | Wire (gzip) | Stored raw |
| --- | --- | ---: | ---: | ---: | ---: |
| Colorado Front Range | RRFS (3 km) | 84 | 6,132 | 33.3 MB | 101 MB |
| Colorado Front Range | GFS | 40 | 2,240 | 5.6 MB | 24 MB |
| Colorado Front Range | HRDPS (box edge) | 32 | 288 | 0.3 MB | 3 MB |
| Southern Alps | WRF-NZ (1.5 km) | 48 | | 14.7 MB | 51 MB |
| Alps | ICON-EU | 40 | | 15 MB | |

- **Basemap & terrain**: ~3.7 KB/vector tile, ~165 KB/terrain tile (60 km square
  Mapterhorn z10: 9.9 MB Alps, 8.7 MB Queenstown).
- **Warm reload**: 665 ms with pack vs 865 ms without worker (fixture, headless
  Chromium; see [`pnpm smoke:packs`](development.md#tests-and-builds)).
- **Refresh policy**: checks 4 s after first paint and on return after 30 min;
  pauses auto-transfers on Offline, Save-Data, or 2G; resumes interrupted
  downloads on foreground return.
- **Download pool** ([pack-pool.ts](../apps/preview/src/features/packs/pack-pool.ts)):
  starts at 12 lanes (bounds 6–16), widens by 2 while throughput rises >= 10%,
  batches series requests to 512 KiB (frame packs 256 KiB), and falls back to
  frame-by-frame on refusal. Fresh ICON-EU series download: 37.5 s → 10.8 s
  (8 → 17 req/s); 240 fine chunks: 8.1–8.5 s → 4.7–5.2 s.

## Historical benchmarks

- **Field switch warm (16 Dec 2026)**: once per settled view, the drawn hour of
  the other row Fields (detail and coarse level, background) goes to the map
  chunk cache. A switch after the view settles fetches 0 current-hour chunks
  (was 2 GFS, 4 ICON-EU, 5 RRFS). Click to `av:presented` for Climb /
  Convergence / Stars (SwiftShader, local build against production, mean of 2
  runs): GFS 2,425 / 1,390 / 936 → 1,668 / 952 / 805 ms, ICON-EU 2,356 / 1,418 /
  1,242 → 1,208 / 526 / 456 ms. Cost per view: GFS 6 requests / 9 KB, ICON-EU
  z8 12 / 35 KB, z6 18 / 100 KB, RRFS z8 15 / 10 KB. On RRFS only the first
  switch per view found its chunks still cached.
- **Pan & zoom (3 Dec 2026)**: snapped views + 2 parked views + parallel horizon
  warming cut `bench:scrub --gestures` requests (GFS Virginia, SwiftShader): pan
  away 92 → 20, zoom in 103 → 99, zoom out 110 → 0, pan back 244 → 0, zero
  `av:cleared`.
- **Sky warming (2 Dec 2026)**: 3 in-flight `/samples` requests across hour
  steps eliminated late/missing sky layers on 3.5 s and 150 ms scrubs.
- **Hidden Field (2 Dec 2026)**: skipping hidden-Field lift fetches (`field=0`)
  cut per-step requests 8 → 0 and wind paint 590–760 ms → 130–300 ms.
- **Forecast bytes (29 Nov 2026)**: per-height 5,120 B planar `i16` wind chunks
  (vs 110,592 B `f32`), post-cache gzip, snapped sky boxes, and factored
  regular-grid projection cut 128 × 128 wind prep 8.6 → 3.7 ms median (13.6 →
  4.0 ms p95).
- **Overview regression (17 Nov 2026)**: coalesced notifications and skipped
  unchanged opacity writes cut 120 idle render pairs: paint writes 240 → 0,
  budget checks 480 → 0, memory-accounting calls/query 41 → 1.
