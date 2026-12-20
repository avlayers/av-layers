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
| Ridge terrain tiles ([ridge.ts](../apps/api/src/ridge.ts)) | <= 1 MiB per object | One R2 read per miss; immutable for a day, build id in the path | z10 base or z11 response tiles and their build manifest under `terrain/ridge/<build>/`; an unstored tile is 404 `no-tile` |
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
- **MCP spend cap**: the [MCP Worker](../apps/mcp/README.md#spend-cap) counts
  its API requests against monthly, daily and per-address caps.
  `CALL_LIMITER` ([apps/mcp/wrangler.json](../apps/mcp/wrangler.json)) allows
  about 120 tool calls a minute per caller (staging 30); the binding counts per
  Cloudflare location and settles over seconds.
- **Map-data frame descriptor**: capped at 32 KiB
  ([wind-data.ts](../packages/contracts/src/wind-data.ts); GFS reserves
  22,544 B with 9 fields; HRDPS 29,256 B).
- **Route packs** ([route-pack.ts](../packages/contracts/src/route-pack.ts)):
  `/route-pack` joins ranges within 64 KiB under a 4 MiB read budget;
  `/route-packs` batches one day's blocks (2 built at a time) sharing the
  `/route-pack` response cache.
- **Profile paging** ([point-products.ts](../packages/contracts/src/point-products.ts)):
  JSON responses cap at 1 MiB. The point loader pages via `maxProfileFrames`
  (1 scalar group, <= 6 profile groups/page; GFS's 104 frames span 15 pages).
  [smoke-api.ts](../scripts/smoke-api.ts) pages 62 + 42;
  [monitor-health.ts](../scripts/monitor-health.ts) records first-page TTFB.
  Publication compacts scalar hours in
  [serving-groups.ts](../apps/batch/src/serving-groups.ts).

## Browser client budgets

| Subsystem | Limits | Owner |
| --- | --- | --- |
| Request scheduler | 24 active (`VITE_FORECAST_REQUESTS`: 16/24/32), 64 queue, <= 1 MiB/req (16 KiB initial watermark); foreground reserves 4 slots & 4 MiB | [client-request-scheduler.ts](../packages/client/src/client-request-scheduler.ts), [services.ts](../apps/preview/src/app/services.ts) |
| Preparation memory budget | 128 MiB (`<= 4 GiB` device), 256 MiB (unknown), 512 MiB (high-memory); 24 MiB foreground reserve | [memory-budget.ts](../apps/preview/src/app/memory-budget.ts) |
| Lift map mosaics | <= 1 MiB fetch (`MOSAIC_VIEW_MAX_BYTES`), <= 2 MiB mosaic; <= 8 active mosaics (3 horizon loaded, rest warmed 4 at a time), <= 64 coarse mosaics, 2 parked views; 16 MiB / 4,096-entry chunk cache; 3-hour convergence prefetch | [lift-map-overlay.ts](../apps/preview/src/features/lift-map/lift-map-overlay.ts) |
| Numeric wind & gusts | 32 MiB / 4,096-entry wind cache, 8 MiB detail reserve, 8 MiB GPU display lease, <= 12 foreground / 4 background reqs (64-tile stripes <= 1 MiB); 2 MiB / 256-entry launch-gust cache | [wind-deck.ts](../apps/preview/src/features/wind/wind-deck.ts), [launch-gust.ts](../apps/preview/src/features/sites/launch-gust.ts) |
| Ridge | Up to 64 decoded terrain tiles (36.25 MiB) across both levels, a 1 MiB index on first refinement, one hour preparing at a time. Optional z11 reads cover up to 16 visible tiles after the selected view settles. Up to 32 indexed images including pending wind grids (14 B per sample) within 32 MiB or 20% of the background budget, whichever is smaller. One active RGBA image, ≤ 4096 px per edge. | [ridge-field.ts](../apps/preview/src/features/ridge/ridge-field.ts) |
| Sky bitmaps (LRU) | Clouds <= 16.5 MiB (48 × 352×256 RGBA8); rain cuffs <= 9.19 MiB (48 × 224×224 RGBA8) | [cloud-layer.ts](../apps/preview/src/features/sky/cloud-layer.ts), [rain-cuff-layer.ts](../apps/preview/src/features/sky/rain-cuff-layer.ts) |
| Legacy raster fallback | 120 MiB viewport envelope (`VIEWPORT_BYTES`), 16.67 MiB 50-texture pool, 48 MiB compressed tile cache, 24 MapLibre tiles, <= 4 retained sources; overviews <= 768 MiB / 4096 px (400 ms pan settle, 100 ms detail defer) | [raster-budget.ts](../apps/preview/src/features/raster/raster-budget.ts) |

Under memory pressure, lift mosaics evict parked views, then previews, then
pending-release, then retained, keeping the active frame.
[Glide](../apps/preview/src/features/glide/README.md) shares the wind cache and
warms one pin/frame at a time.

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

Worker bundle: 168 KB gzip, 5.6 MiB Node heap.
`pnpm --filter @av/api build` fails above 785,000 B unminified `dist/index.js`
(770 KB measured) or if classic zod enters the bundle.
`pnpm --filter @av/mcp build` fails above 667,000 B minified `dist/index.js`
(615 KB measured; the MCP SDK brings classic zod).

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
