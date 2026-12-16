# Serving resource budgets

The API bounds concurrent requests, R2 range reads, cache memory, and response
allocations in [apps/api/src/resources.ts](../apps/api/src/resources.ts). Limits
apply across all grids touched by a request. Live deployments are listed in
[deployments](status.md).

## API caches and concurrency

| Cache / pool | Capacity | Concurrency / TTL | Notes |
| --- | --- | --- | --- |
| Front cache (Workers Cache) | Edge-managed | Build expiry (`must-revalidate`) | Serves immutable tile, map-data, series, and route-pack hits before Worker execution; isolated by deployment version |
| Pointer cache | 32 entries, 512 KiB | 15 s positive / 5 s unavailable | Shared via Cache API; build-ID miss coalesces refresh throttled to 1 req/s |
| Discovery response cache | Shared response pool | Remaining pointer/build TTL | Catalog, latest, and retained-run lists; ETags with browser revalidation |
| Manifest cache | 64 entries, 4 MiB | 4 cold loads; build expiry | Cache API stores verified bytes; digest and retained binding recheck on read |
| Coverage cache | 32 entries, 20 MiB | 2 cold loads | Verifies SHA-256; point reads page <= 4 blocks when paged; Cache API `/__av-storage/v1/` (1 s lookup timeout) |
| Wind metadata cache ([wind-data.ts](../apps/api/src/wind-data.ts)) | 2 MiB raw (128), 256 KiB roots (32), 512 KiB frames (128), 256 KiB layouts (32) | Shared binary-read queue | Series copy indexes: 16 entries, 2 MiB ([wind-series.ts](../apps/api/src/wind-series.ts)) |
| PMTiles directory cache | 256 entries, 2 MiB (max 16,384 entries/dir) | 8 tile reads; 8 active ranges, 128 waiters | Legacy retained raster builds; header/leaf ranges use Cache API |
| Binary sample & provenance reads | Shared stream pool | 32 active, 128 queued FIFO, 192 waiters; <= 8/request | Coalesces identical range reads; 15 s deadline including queue time |
| Stream & response pools | 32 MiB stream/verify; 16 MiB outgoing (4× body lease) | 15 s timeout | Exceeding any pool or concurrency cap returns uncached HTTP 503 |

### Per-object caps and rate limits

- **Object caps**: pointer 128 KiB, manifest 512 KiB, coverage descriptor
  128 KiB, tile bitset 512 KiB, provenance 4 MiB, PMTiles range 1 MiB, combined
  sample ranges 256 KiB, v5 scalar/profile shard 64 MiB. Aggregate build bytes
  are enforced by [`BUILD_BUDGETS`](../apps/batch/src/capacity.ts).
- **JSON & URL caps**: 32,768 tokens for manifests/series indexes, 8,192 for
  other metadata, 262,144 for provenance; depth <= 32, container size <= 256;
  URLs <= 16 KiB.
- **Rate limits** (per IP, including Worker cache hits): `NUMERIC_RATE_LIMITER`
  at 200,000 req / 10 s; `SAMPLE_RATE_LIMITER` at 100,000 req / 10 s (point,
  profile, route-pack, lift-fallback). Clients retry once after `Retry-After` or
  back off.
- **Map-data frame descriptor**: capped at 32 KiB (configured GFS reserves
  22,544 B with 9 scalar fields; HRDPS reserves 29,256 B).
- **Route packs**: `/route-pack` joins ranges within 64 KiB under a 4 MiB read
  budget (<= [`MAX_ROUTE_PACK_BYTES`](../packages/contracts/src/route-pack.ts)).
  `/route-packs` batches blocks of one day up to
  [`ROUTE_PACKS_MAX_BYTES`](../packages/contracts/src/route-pack.ts), building
  two at a time and sharing the `/route-pack` response cache.
- **Profile paging**: JSON responses cap at 1 MiB. The point loader pages frames
  via `maxProfileFrames` (1 scalar group, <= 6 profile groups per page) in
  [point-products.ts](../packages/contracts/src/point-products.ts). GFS's 72
  frames (40 map + 32 outlook in 8 groups of 4) span 9 pages (smoke checks page
  62 + 10 in [smoke-api.ts](../scripts/smoke-api.ts);
  [monitor-health.ts](../scripts/monitor-health.ts) records first-page TTFB).
  Publication compacts scalar hours in
  [serving-groups.ts](../apps/batch/src/serving-groups.ts).

## Browser client budgets

- **Request scheduler** ([client-request-scheduler.ts](../packages/client/src/client-request-scheduler.ts),
  [services.ts](../apps/preview/src/app/services.ts)): 24 active forecast
  requests (`VITE_FORECAST_REQUESTS`: 16, 24, or 32), 64-slot queue, 1 MiB max
  in flight per request (16 KiB initial watermark when size is unknown).
  Foreground reserves 4 slots and 4 MiB (2 and 2 MiB below 16 active), evicts
  queued background prefetch when full, and promotes active handles in place.
- **Preparation memory budget** ([memory-budget.ts](../apps/preview/src/app/memory-budget.ts)):
  128 MiB (`deviceMemory <= 4 GiB`), 256 MiB (unknown), or 512 MiB (validated
  high-memory), with a 24 MiB foreground reserve.
- **Lift map**: fetches <= 1 MiB (`MOSAIC_VIEW_MAX_BYTES`) and builds <= 2 MiB
  mosaics, stepping coarser if needed. Keeps <= 8 mosaics for the active view
  (3 horizon frames loaded, rest warmed 4 at a time), <= 64 coarse day-preview
  mosaics, and 2 parked views (snapped to a 20%-padded lattice and quarter-zoom).
  Chunks use a 16 MiB, 4,096-entry cache (`MAP_CACHE_CAPACITY_BYTES`). Under
  pressure: frees parked views, then previews, then pending-release, then
  retained, keeping the active frame. Convergence lines prefetch 3 intended
  hours.
- **Wind & sky**: numeric wind uses a 32 MiB, 4,096-entry cache
  (`WIND_CACHE_CAPACITY_BYTES`), 8 MiB detail reserve (`WIND_NUMERIC_BYTES`),
  8 MiB GPU display lease (`WIND_DISPLAY_BYTES`), and <= 12 foreground / 4
  background requests per load (64-tile canonical stripes, <= 1 MiB). Launch
  gusts use a 2 MiB, 256-entry cache (`GUST_CACHE_BYTES`).
  [Glide](../apps/preview/src/features/glide/README.md) shares the wind cache
  and warms one pin/frame at a time. Sky bitmaps lease from the preparation
  budget with LRU eviction: [cloud-layer.ts](../apps/preview/src/features/sky/cloud-layer.ts)
  <= 16.5 MiB (48 × 352×256 RGBA8),
  [rain-cuff-layer.ts](../apps/preview/src/features/sky/rain-cuff-layer.ts)
  <= 9.19 MiB (48 × 224×224 RGBA8).
- **Legacy raster fallback** ([raster-budget.ts](../apps/preview/src/features/raster/raster-budget.ts)):
  120 MiB viewport envelope (`VIEWPORT_BYTES`) with 16.67 MiB 50-texture pool,
  48 MiB compressed tile cache, 24-entry MapLibre tile cache (`RASTER_PAN_TILES`),
  and <= 4 retained sources (each 256² RGBA8 mipmapped tile charged at
  349,524 B + 16,384 B decode). Overviews cap at 768 MiB / 4096 px edge (<= 3
  frames on `<= 4 GiB` devices), wait 400 ms after camera rest before replacing
  a padded view, and defer cold detail 100 ms on time change.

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

Grouping 1 / 2 / 4 map frames per profile object reduced 40-frame cold reads
from 47 to 27 / 17 (cold TTFB 134 / 102 / 89 ms; selected hour flat at 7 reads).
Across all 72 frames via [client-point.ts](../packages/client/src/client-point.ts),
parallel paging kept cold completion to 106 / 99 / 94 ms (warm 5.3 / 4.5 /
3.3 ms), so the current layout stays pending publisher memory trials
([capacity.ts](../apps/batch/src/whole-domain/capacity.ts)).

## Flying sites

Preview loads [site tiles](../apps/preview/src/features/sites/README.md) for the
viewport plus half a view around it (<= 24 per move, nearest first; <= 28 KB
gzip each, 27.6 KB max in
[site-catalog.test.ts](../apps/preview/src/features/sites/site-catalog.test.ts)).
Launch search lazy-loads `index.json` once on focus/hover (<= 280 KB gzip;
273 KB measured for 14,627 launches, 1,614 regions, 2,100 towns).

## Memory envelope

Conservative modeled Worker footprint at 20 concurrent requests: **110 MiB**
(full Worker measurement pending after expanding the coverage cache from the
prior 96 MiB gate):

- 32 MiB isolate caches (combined ceiling: 512 KiB pointer, 4 MiB manifest,
  20 MiB coverage, 2 MiB PMTiles dirs, 3 MiB wind metadata, 2 MiB wind series
  indexes, 512 KiB donor-cell profiles)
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
