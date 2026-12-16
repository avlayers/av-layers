# Preview timeline performance

Benchmarks, offline-pack sizing, bundle caps, and render trace marks for
`@av/preview`.

## Benchmark commands

- **Scrub & gestures**: `pnpm bench:scrub --url <preview> [--profile full|reduced]`
  (or `--fixture`) steps hours at full wind particle quality by default and
  reports requests started and ms to `av:painted` per layer (map, `wind`,
  `clouds`, `isobars`, `rain`, `conv-lines`). Add `--gestures` to run pan away,
  zoom in, zoom out, and pan back, reporting requests by kind, paint latency,
  and cleared layers (`av:cleared`).
- **Wind stage timing**: dev builds with `benchObserver` add `windStages`
  (`cache`: `grid`/`decoded`/`miss`, `requestMs`, `waitMs`, `installMs`,
  `loadMs`, `decodeMs`, `prepareMs`, `gridMs`, `drawMs`). Compare software and
  hardware GL renderers separately.
- **Forecast bytes**: `pnpm bytes --url <preview> [--view default|gfs-alps|icon-alps]`
  measures wire/decoded bytes, request counts, and settled WebGL draw calls/s
  across first forecast, settle (5 s idle, 60 s cap), three time steps, and one
  pan. Gate regressions with `--max <phase>=<bytes>`,
  `--max-requests <phase>=<count>`, and `--max-draws <per-second>`.
- **Live overlay**: append `?perf=1` on a real device to display first picture,
  paint times, requests, cleared layers, final launch fits, long tasks, and p95
  frame time.

## Bundle caps

[apps/preview/vite.config.ts](../apps/preview/vite.config.ts) caps gzip JS and
CSS per chunk group. `AV_BUNDLE_REPORT=1 pnpm --filter @av/preview build` prints
measured bytes vs caps (also logged in CI verify summaries). Moving a cap
requires a dedicated PR explaining why and updating the table below.

| Group | Cap set by | Why |
| --- | --- | --- |
| Entry JS (`index.html`) | #651, 15 Dec 2026 | Reclaimed startup headroom after audit and launch link wiring |
| First-forecast JS (`index.html`) | #802, 15 Dec 2026 | Launch checks, altitude reference, cell-aligned clouds, and flight windows |
| Lazy JS (`index.html`) | #802, 15 Dec 2026 | Charts, equipment zones, parent warnings, and held point inventory |
| [Glide](../apps/preview/src/features/glide/README.md) JS & CSS | #818, 15 Dec 2026 | On-demand calculator, map, and profile (initial: 13,877 B JS, 2,582 B CSS) |
| Entry CSS (`index.html`) | #651, 15 Dec 2026 | Shared app tokens and startup chrome |
| First-forecast CSS (`index.html`) | #651, 15 Dec 2026 | Stacked launch header, 320 px narrow card, and rem font sizes |
| Lazy CSS (`index.html`) | #651, 15 Dec 2026 | Windgram, route, airspace, and offline pack styles |
| Worker | #651, 15 Dec 2026 | MapLibre GL worker |
| Service worker (`sw.js`) | #456, 14 Dec 2026 | Cross-build offline tile and route-pack fallback for mixed-cycle packs |
| Launches Entry / First-forecast JS (`launches.html`) | #494, 14 Dec 2026 | Zero-MapLibre `/launches` directory shell, search, and site catalog |
| Launches Lazy JS (`launches.html`) | #802, 15 Dec 2026 | Chart deck, daylight comparison, parent warnings, and bottom time bar |
| Launch downloads | #622 | On-demand launch pack operations |
| Launches Entry / First-forecast CSS (`launches.html`) | #494, 14 Dec 2026 | Standalone `/launches` directory shell styles |
| Launches Lazy CSS (`launches.html`) | #494, 14 Dec 2026 | `LaunchPage`, point widgets, and Windgram chart styles |

## Render quality and trace marks

Automated browsers default to reduced wind particles; pass `?renderQuality=full`
for production quality. [`traceMark`](../apps/preview/src/platform/trace.ts)
emits `av:requested`, `av:metadata-ready`, `av:bytes-ready`, `av:prepared`,
`av:uploaded`, `av:painted` (first deck.gl draw for wind; 2 rAFs after upload
for other layers), `av:presented`, `av:settled`, `av:cleared`, and `av:launches`
(`{ visible, fitFinal, msToFinal }`, plus dev `demotions`, which must stay 0).

## Offline packs (4–6 Dec 2026)

A pack ([packs.ts](../apps/preview/src/features/packs/packs.ts)) stores one
framed area (<= 250 km/side), the 8 most recently saved launches (0.5° boxes),
or an Offline-enabled route. Each pack holds the 3 finest covering models plus
the finest global model: remaining run hours of fine cells, lift/scalar
pyramids, wind overviews (finest levels fitting <= 64 tiles), native wind within
0.06° of saved launches/turnpoints, basemap to z13 (<= 2,500 tiles), Mapterhorn
terrain to z10, launches, saved point forecasts, and <= 240 route packs/run.
Service-worker lifecycle lives in [ADR 0006](decisions/0006-service-worker.md).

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
  Mapterhorn z10: 9.9 MB Alps, 8.7 MB Queenstown). Saved GFS point series (72
  frames): ~0.4 MB JSON.
- **Warm reload** (fixture, headless Chromium): 665 ms with pack vs 865 ms
  without worker (`pnpm smoke:packs`).
- **Refresh policy**: checks 4 s after first paint and on return after 30 min;
  pauses auto-transfers on Offline, Save-Data, or 2G; resumes interrupted
  downloads on foreground return.
- **Download pool** ([pack-pool.ts](../apps/preview/src/features/packs/pack-pool.ts)):
  starts at 12 lanes (bounds 6–16), widens by 2 while throughput rises >= 10%,
  batches series requests to 512 KiB (frame packs 256 KiB), and falls back to
  frame-by-frame on refusal. Cut fresh ICON-EU series download from 37.5 s (8
  req/s) to 10.8 s (17 req/s) and 240 fine chunks from 8.1–8.5 s to 4.7–5.2 s.

## Historical benchmarks

- **Pan & zoom (3 Dec 2026)**: snapping views, parking 2 prior views, keeping
  wind/lines during pans, and parallel horizon warming reduced `bench:scrub
  --gestures` requests (GFS Virginia, SwiftShader): pan away 92 → 20, zoom in
  103 → 99, zoom out 110 → 0, pan back 244 → 0, with zero `av:cleared`.
- **Sky warming (2 Dec 2026)**: keeping 3 `/samples` requests in flight across
  hour steps eliminated late/missing sky layers on 3.5 s and 150 ms scrubs.
- **Hidden Field (2 Dec 2026)**: skipping hidden-Field lift fetches (`field=0`)
  cut per-step requests from 8 to 0 and wind paint from 590–760 ms to
  130–300 ms.
- **Forecast bytes (29 Nov 2026)**: splitting wind overviews to per-height
  5,120 B planar `i16` chunks (vs 110,592 B all-height `f32`), gzipping `200`
  chunk responses after Cache API lookup, snapping sky boxes to power-of-two
  lattices, and factoring regular-grid lattice projection cut 128 × 128 wind
  prep from 8.6 ms to 3.7 ms median (13.6 → 4.0 ms p95).
- **Overview regression repair (17 Nov 2026)**: coalescing overview
  notifications and skipping unchanged opacity writes eliminated 240 redundant
  paint writes, 480 budget checks, and 2 nested updates over 120 idle render
  pairs (memory-accounting calls per query: 41 → 1).
