# Serving resource budgets

The API bounds concurrent requests, R2 range reads, cache memory, and response
allocations in [apps/api/src/resources.ts](../apps/api/src/resources.ts). Limits
apply across all grids touched by a request.

## API caches and concurrency

| Cache / pool | Capacity | Concurrency / TTL | Notes |
| --- | --- | --- | --- |
| Front cache (Workers Cache) | Edge-managed | Build expiry (`must-revalidate`) | Serves immutable tile, map-data, series, and route-pack hits before Worker execution; isolated by deployment version |
| Pointer cache | 32 entries, 512 KiB | 15 s positive / 5 s unavailable | Shared via Cache API; build-ID miss coalesces refresh at 1 req/s |
| Discovery response cache | Shared response pool | Remaining pointer/build TTL | Catalog, latest, and retained-run lists; ETags with browser revalidation |
| Manifest cache | 64 entries, 4 MiB | 4 cold loads; build expiry | Cache API stores verified bytes; digest and retained binding recheck on read |
| Coverage cache | 32 entries, 20 MiB | 2 cold loads | Verifies SHA-256; point reads page <= 4 blocks when paged; Cache API `/__av-storage/v1/` (1 s timeout) |
| Wind metadata cache ([wind-data.ts](../apps/api/src/wind-data.ts)) | 2 MiB raw, 256 KiB roots, 512 KiB frames, 256 KiB layouts | Shared binary-read queue | Series copy indexes: 16 entries, 2 MiB ([wind-series.ts](../apps/api/src/wind-series.ts)) |
| PMTiles directory cache | 256 entries, 2 MiB | 8 tile reads; 8 active ranges, 128 waiters | Legacy retained raster builds; header/leaf ranges use Cache API |
| Binary sample & provenance reads | Shared stream pool | 32 active, 128 queued FIFO, 192 waiters; <= 8/request | Coalesces identical range reads; 15 s deadline including queue time |
| Stream & response pools | 32 MiB stream/verify; 16 MiB outgoing (4× body lease) | 15 s timeout | Exceeding any pool or concurrency cap returns uncached HTTP 503 |

### Object caps, rate limits, and paging

- **Object, JSON & URL caps**: enforced in
  [apps/api/src/resources.ts](../apps/api/src/resources.ts) (v5 shard <= 64 MiB;
  provenance <= 4 MiB; combined sample ranges <= 256 KiB; aggregate build bytes
  in [`BUILD_BUDGETS`](../apps/batch/src/capacity.ts)).
- **Rate limits** ([apps/api/wrangler.json](../apps/api/wrangler.json), per IP
  including Worker cache hits): `NUMERIC_RATE_LIMITER` (200k req / 10 s) and
  `SAMPLE_RATE_LIMITER` (100k req / 10 s). Clients retry once after
  `Retry-After` or back off.
- **Map-data frame descriptor**: capped at 32 KiB
  ([wind-data.ts](../packages/contracts/src/wind-data.ts); GFS reserves
  22,544 B with 9 fields; HRDPS 29,256 B).
- **Route packs** ([route-pack.ts](../packages/contracts/src/route-pack.ts)):
  `/route-pack` joins ranges within 64 KiB under a 4 MiB read budget;
  `/route-packs` batches one day's blocks (2 built at a time) sharing the
  `/route-pack` response cache.
- **Profile paging** ([point-products.ts](../packages/contracts/src/point-products.ts)):
  JSON responses cap at 1 MiB. The point loader pages via `maxProfileFrames`
  (1 scalar group, <= 6 profile groups/page; GFS's 72 frames span 9 pages).
  [smoke-api.ts](../scripts/smoke-api.ts) pages 62 + 10;
  [monitor-health.ts](../scripts/monitor-health.ts) records first-page TTFB.
  Publication compacts scalar hours in
  [serving-groups.ts](../apps/batch/src/serving-groups.ts).

## Browser client budgets

| Subsystem | Limits | Owner |
| --- | --- | --- |
| Request scheduler | 24 active (`VITE_FORECAST_REQUESTS`: 16/24/32), 64 queue, <= 1 MiB/req (16 KiB initial watermark); foreground reserves 4 slots & 4 MiB | [client-request-scheduler.ts](../packages/client/src/client-request-scheduler.ts), [services.ts](../apps/preview/src/app/services.ts) |
| Preparation memory budget | 128 MiB (`<= 4 GiB` device), 256 MiB (unknown), 512 MiB (high-memory); 24 MiB foreground reserve | [memory-budget.ts](../apps/preview/src/app/memory-budget.ts) |
| Lift map mosaics | <= 1 MiB fetch (`MOSAIC_VIEW_MAX_BYTES`), <= 2 MiB mosaic; <= 8 active mosaics (3 horizon loaded, rest warmed 4 at a time), <= 64 day-previews, 2 parked views; 16 MiB / 4,096-entry chunk cache; 3-hour convergence prefetch | [lift-map-overlay.ts](../apps/preview/src/features/lift-map/lift-map-overlay.ts) |
| Numeric wind & gusts | 32 MiB / 4,096-entry wind cache, 8 MiB detail reserve, 8 MiB GPU display lease, <= 12 foreground / 4 background reqs (64-tile stripes <= 1 MiB); 2 MiB / 256-entry launch-gust cache | [wind-deck.ts](../apps/preview/src/features/wind/wind-deck.ts), [launch-gust.ts](../apps/preview/src/features/sites/launch-gust.ts) |
| Sky bitmaps (LRU) | Clouds <= 16.5 MiB (48 × 352×256 RGBA8); rain cuffs <= 9.19 MiB (48 × 224×224 RGBA8) | [cloud-layer.ts](../apps/preview/src/features/sky/cloud-layer.ts), [rain-cuff-layer.ts](../apps/preview/src/features/sky/rain-cuff-layer.ts) |
| Legacy raster fallback | 120 MiB viewport envelope (`VIEWPORT_BYTES`), 16.67 MiB 50-texture pool, 48 MiB compressed tile cache, 24 MapLibre tiles, <= 4 retained sources; overviews <= 768 MiB / 4096 px (400 ms pan settle, 100 ms detail defer) | [raster-budget.ts](../apps/preview/src/features/raster/raster-budget.ts) |

Under memory pressure, lift mosaics evict parked views, then previews, then
pending-release, then retained, keeping the active frame.
[Glide](../apps/preview/src/features/glide/README.md) shares the wind cache and
warms one pin/frame at a time.

## GFS profile replay

```sh
AV_PROFILE_BENCH=1 pnpm test apps/api/test/profile.test.ts -t 'replays cold' --disableConsoleIntercept
```

[Local Worker replay](../apps/api/test/profile.test.ts) with 10 ms per physical
bucket read, cold / repeat p50 ms over 20 trials (Node 22.23.4, 2026-12-15):

| Request | Frames | Cold reads | Body B | TTFB | Transfer | Decode |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Selected hour | 1 | 7 | 6,444 | 76.1 / 0.33 | 0.03 / 0.03 | 0.12 / 0.08 |
| Windgram page | 6 | 12 | 33,916 | 79.4 / 0.29 | 0.02 / 0.03 | 0.34 / 0.28 |
| Map horizon | 40 | 47 | 236,769 | 133.8 / 0.36 | 0.08 / 0.06 | 2.02 / 1.99 |
| Health first | 62 | 54 | 366,365 | 148.6 / 0.37 | 0.10 / 0.07 | 2.93 / 2.95 |
| Health tail | 10 | 9 | 59,870 | 79.2 / 0.38 | 0.04 / 0.03 | 0.75 / 0.68 |

Grouping 1 / 2 / 4 map frames per profile object cut 40-frame cold reads from 47
to 27 / 17 (cold TTFB 134 / 102 / 89 ms; selected hour flat at 7 reads). Parallel
72-frame paging in [client-point.ts](../packages/client/src/client-point.ts)
completed in 106 / 99 / 94 ms cold (5.3 / 4.5 / 3.3 ms warm), so the current
layout stays pending publisher memory trials
([capacity.ts](../apps/batch/src/whole-domain/capacity.ts)).

## Flying sites

Preview loads [site tiles](../apps/preview/src/features/sites/README.md) for the
viewport plus half a view around it (<= 24/move, <= 28 KB gzip each, 27.6 KB
max in [site-catalog.test.ts](../apps/preview/src/features/sites/site-catalog.test.ts)).
Launch search lazy-loads `index.json` once on focus/hover (<= 280 KB gzip;
273 KB measured for 14,627 launches, 1,614 regions, 2,100 towns).

## Memory envelope

Conservative modeled Worker footprint at 20 concurrent requests: **110 MiB**
(full Worker measurement pending after expanding the coverage cache from the
prior 96 MiB gate):

- 32 MiB isolate caches (pointer 512 KiB, manifest 4 MiB, coverage 20 MiB,
  PMTiles dirs 2 MiB, wind metadata 3 MiB, wind series indexes 2 MiB, donor-cell
  profiles 512 KiB)
- 32 MiB active stream and verification buffers
- 16 MiB outgoing response reservations
- 8 MiB transient parsed metadata
- 22 MiB Worker runtime and stack headroom

Worker bundle: 419 KB minified (120 KB gzip), 5.6 MiB Node heap.
`pnpm --filter @av/api build` fails above 760,000 B unminified `dist/index.js`
(719 KB measured) or if classic zod enters the bundle.

## Runtime and load checks

- `pnpm test:integration apps/api`: verifies in local `workerd` that 8
  concurrent requests coalesce into one R2 read even if the first client
  disconnects.
- Diagnostic headers: `X-Av-R2-Reads`, `X-Av-R2-Bytes`, `X-Av-Cache-Hits`,
  `X-Av-Coalesced`, `X-Av-Response-Cache`, `Cf-Cache-Status`, `Age`, and
  `Server-Timing` (`admit`, `r2`, total wall time). Measure decode CPU locally
  because the Workers clock advances on I/O.
- Flags: `AV_REQUEST_METRICS=true` logs structured route counters;
  `AV_RESPONSE_CACHE=off` disables Cache API reuse while keeping isolate caches.
- Load test profile: 5 min per cache mode at 10 req/s (90% tiles, 4% samples,
  6% metadata, max 20 concurrent, 3,000 requests), sampling
  `Runtime.getHeapUsage` every 100 ms.
