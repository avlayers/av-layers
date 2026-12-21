# Serving resource budgets

The API bounds concurrent requests, R2 range reads, cache memory, and response
allocations in [apps/api/src/resources.ts](../apps/api/src/resources.ts). Limits
apply across all grids touched by a request.

## API caches and concurrency

| Cache / pool | Capacity | Concurrency / TTL | Notes |
| --- | --- | --- | --- |
| Front cache (Workers Cache) | Edge-managed | Up to 1 day, capped by build expiry (`must-revalidate`) | [Front-cache hits](../apps/api/src/http.ts) for legacy tiles, map data, series, route packs and ridge assets skip Worker execution |
| Pointer cache | 32 entries, 512 KiB | 15 s positive / 5 s unavailable | Shared via Cache API; build-ID miss coalesces refresh at 1 req/s |
| Discovery response cache | Shared response pool | Remaining pointer/build TTL | Catalog, latest, and retained-run lists; ETags with browser revalidation |
| Manifest cache | 64 entries, 4 MiB | 4 cold loads; build expiry | Cache API stores verified bytes; digest and retained binding recheck on read |
| Coverage cache | 32 entries, 20 MiB | 2 cold loads | Verifies SHA-256; [point reads](../apps/api/src/coverage.ts) use up to 4 pages or the full directory; Cache API `/__av-storage/v1/` (1 s timeout) |
| Wind metadata cache ([wind-data.ts](../apps/api/src/wind-data.ts)) | 2 MiB raw, 256 KiB roots, 512 KiB frames, 256 KiB layouts | Shared binary-read queue | Series copy indexes: 16 entries, 2 MiB ([wind-series.ts](../apps/api/src/wind-series.ts)) |
| PMTiles directory cache | 256 entries, 2 MiB | 8 tile reads; 8 active ranges, 128 waiters | Legacy retained raster builds; header/leaf ranges use Cache API |
| Binary sample & provenance reads | Shared stream pool | 32 active, 128 queued FIFO, 192 waiters; <= 8/request | Coalesces identical range reads; 15 s deadline including queue time |
| Ridge terrain tiles ([ridge.ts](../apps/api/src/ridge.ts)) | <= 1 MiB per object | One R2 read per miss; immutable for a day, build id in the path | z10 base or z11 response tiles and their build manifest under `terrain/ridge/<build>/`; an unstored tile is 404 `no-tile` |
| Stream & response pools | 32 MiB stream/verify; 16 MiB outgoing (4× body lease) | 15 s timeout | Exceeding any pool or concurrency cap returns uncached HTTP 503 |

### Object caps, rate limits, and paging

- [Build budgets](../apps/batch/src/capacity.ts) cap v5 shards at 64 MiB.
  [Provenance](../packages/contracts/src/json.ts) is bounded at 4 MiB and
  [combined sample ranges](../packages/contracts/src/format.ts) at 256 KiB.
  [Transects](../packages/contracts/src/transect.ts) allow 48 range reads
  within the same byte limit.
- [Per-IP limits](../apps/api/wrangler.json) apply before the Worker's
  Cache API lookup. `NUMERIC_RATE_LIMITER` covers map data and series
  (200k requests per 10 s). `SAMPLE_RATE_LIMITER` covers samples, profiles,
  transects, route packs and lift fallback reports (100k per 10 s).
- **MCP spend cap**: the [MCP Worker](../apps/mcp/README.md#spend-cap) counts
  its API requests against monthly, daily and per-address caps.
  `CALL_LIMITER` ([apps/mcp/wrangler.json](../apps/mcp/wrangler.json)) allows
  about 120 tool calls a minute per caller (staging 30); the binding counts per
  Cloudflare location and settles over seconds.
- [Map data](../packages/contracts/src/wind-data.ts) allows 32 KiB per frame
  descriptor, 1 MiB per span and 512 KiB per frame or series pack.
- **Route packs** ([route-pack.ts](../packages/contracts/src/route-pack.ts)):
  `/route-pack` joins ranges within 64 KiB under a 4 MiB read budget;
  `/route-packs` batches one day's blocks (2 built at a time) sharing the
  `/route-pack` response cache.
- **Profile paging** ([point-products.ts](../packages/contracts/src/point-products.ts)):
  JSON responses cap at 1 MiB. [API probes](../scripts/smoke-api.ts) page
  with `maxProfileFrames` for the published level and layer counts.
  The [point loader](../packages/client/src/client-point.ts) also groups
  pages by scalar shard, targeting up to six profile groups per page within
  the 16-page limit. The [104-frame fixture](../packages/client/src/client-point.test.ts)
  takes 15 profile pages.

## Browser client budgets

| Subsystem | Limits | Owner |
| --- | --- | --- |
| Request scheduler | 24 active and 24 MiB in flight by default (`VITE_FORECAST_REQUESTS` sets both to 16, 24 or 32), 64 queued, 4 slots and 4 MiB reserved for foreground | [client-request-scheduler.ts](../packages/client/src/client-request-scheduler.ts), [services.ts](../apps/preview/src/app/services.ts) |
| Preparation memory budget | 128 MiB on devices reporting up to 4 GiB, 256 MiB otherwise, 24 MiB foreground reserve | [memory-budget.ts](../apps/preview/src/app/memory-budget.ts) |
| Lift and Field mosaics | <= 1 MiB fetch (`MOSAIC_VIEW_MAX_BYTES`), <= 2 MiB mosaic; <= 8 active mosaics (3 horizon loaded, rest warmed 4 at a time), <= 64 coarse mosaics, 2 parked views; 16 MiB / 4,096-entry chunk cache; shared by Lift and other Fields | [lift-map-overlay.ts](../apps/preview/src/features/lift-map/lift-map-overlay.ts) |
| Numeric wind & gusts | 32 MiB / 4,096-entry wind cache, 8 MiB GPU display lease, up to 12 foreground / 4 background requests per load (64-tile stripes <= 1 MiB); 2 MiB / 256-entry launch-gust cache | [client-wind-transport.ts](../packages/client/src/client-wind-transport.ts), [wind-deck.ts](../apps/preview/src/features/wind/wind-deck.ts), [launch-gust.ts](../apps/preview/src/features/sites/launch-gust.ts) |
| Ridge | Up to 64 decoded terrain tiles (36.25 MiB) across both levels, a 1 MiB index on first refinement, one hour preparing at a time. Optional z11 reads cover up to 16 visible tiles after the selected view settles. Up to 32 indexed images including pending wind grids (14 B per sample) within 32 MiB or 20% of the background budget, whichever is smaller. One active RGBA image, ≤ 4096 px per edge. | [ridge-field.ts](../apps/preview/src/features/ridge/ridge-field.ts) |
| Sky bitmaps (LRU) | Clouds <= 16.5 MiB (48 × 352×256 RGBA8); rain cuffs <= 9.19 MiB (48 × 224×224 RGBA8) | [cloud-layer.ts](../apps/preview/src/features/sky/cloud-layer.ts), [rain-cuff-layer.ts](../apps/preview/src/features/sky/rain-cuff-layer.ts) |
| Legacy raster fallback | 120 MiB viewport envelope (`VIEWPORT_BYTES`), 16.67 MiB 50-texture pool, 48 MiB compressed tile cache, 24 pan tiles, up to 4 retained sources, 12 MiB overview reserve | [raster-budget.ts](../apps/preview/src/features/raster/raster-budget.ts) |

Under memory pressure, lift mosaics evict parked views, then previews, then
pending-release, then retained, keeping the active frame.
[Glide](../apps/preview/src/features/glide/README.md) shares the wind cache and
warms one pin/frame at a time.

## Flying sites

Preview loads [site tiles](../apps/preview/src/features/sites/README.md) for the
viewport plus half a view around it (up to 24 tiles per move).
[Catalog tests](../apps/preview/src/features/sites/site-catalog.test.ts)
cap each tile at 28 KB gzip and the search index at 280 KB gzip.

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

`pnpm --filter @av/api build` fails above 785,000 B unminified `dist/index.js`
or if classic zod enters the bundle.
`pnpm --filter @av/mcp build` fails above 667,000 B minified `dist/index.js`
(the MCP SDK brings classic zod).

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
