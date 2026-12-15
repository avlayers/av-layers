# Serving resource budgets

The API bounds concurrent requests, R2 range reads, cache memory, and response
allocations in [apps/api/src/resources.ts](../apps/api/src/resources.ts).
[Project status](status.md) records live deployments. Limits apply to the
combined work across all grids selected by a request.

## Cache and in-flight limits

- **Tile front cache:** Workers Cache shares immutable tile responses through
  its tiers and skips Worker execution on hits. TTL follows the build expiry
  with mandatory revalidation; misses validate and read the tile directly.
  Cache entries are isolated by deployment version. Other routes opt out.
  Cloudflare still consults its cache tiers for those uncached routes because
  the cache is configured per Worker entrypoint. Compare point and discovery
  latency during rollout; the tile path uses the public entrypoint directly.
- **Pointer cache:** 32 entries, 512 KiB max; 15 s positive TTL, 5 s unavailable
  TTL. Validated pointer bytes also use the Cache API with the original absolute
  deadline. A build-ID miss bypasses that shared entry and coalesces a pointer
  refresh throttled to 1 req/s.
- **Discovery response cache:** catalog, latest and retained-run lists share
  the remaining pointer freshness and live build deadlines. Browsers revalidate;
  the Cache API stores bounded bodies under the existing response pool.
- **Client forecast transport:** preview, numeric wind and forecast metadata
  share one [scheduler](../packages/client/src/client-request-scheduler.ts).
  The [app services](../apps/preview/src/app/services.ts) own the limits: 24
  forecast requests stay active by default (`VITE_FORECAST_REQUESTS`: 16, 24 or
  32), background work uses all but four of them, and each request may hold up to
  1 MiB in flight. A request owns its count and byte
  reservation until the body settles or cancellation completes. An explicit
  request reserves its exact known size, its declared identity length, or a
  16 KiB admission watermark, then grows that reservation as streamed bytes
  arrive up to its hard response ceiling; the fetch adapter keeps the 1 MiB
  header reserve. Unknown, malformed and compressed lengths keep the watermark
  until bytes arrive. The queue holds 64 requests.
  Foreground keeps four transfer slots and 4 MiB (two and 2 MiB below 16 active),
  clamped to the configured
  total. Selected work takes priority over queued speculation and evicts a
  queued background prefetch when all 64 slots are occupied. Promotion of a
  queued task changes queue rank; promotion of an active raster or wind consumer
  reaches the physical request handle without a second fetch. A validated
  exact size reserves that size and fails delivered bytes beyond it. The raster
  protocol shares those limits. A tile that has returned HTTP 200 is
  stored in the compressed cache when its caller leaves. The compressed tile cache is 48 MiB including entry overhead.
  Preview retains up to four source handles using
  [viewport memory admission](../apps/preview/src/features/raster/raster-budget.ts), charging 24
  pan tiles and each uploaded 256² RGBA8 mipmapped tile at 349,524 B plus 16,384 B
  transient decode per source, and a once-per-map 50-texture pool at 16.67 MiB.
  MapLibre keeps a 24-entry tile cache across two zoom levels (`RASTER_PAN_TILES`).
  The shared [preparation budget](../apps/preview/src/app/memory-budget.ts) is
  128 MiB for devices reporting at most 4 GiB, 256 MiB when `deviceMemory` is
  unknown or unvalidated, and 512 MiB for validated high-memory devices, with a
  24 MiB foreground reserve. Numeric wind uses a 32 MiB, 4,096-entry cache
  (`WIND_CACHE_CAPACITY_BYTES`), launch gusts use a 2 MiB, 256-entry cache
  (`GUST_CACHE_BYTES`), and one view's wind detail admission stays inside the
  8 MiB `WIND_NUMERIC_BYTES` reserve.
  Preview's 120 MiB viewport envelope (`VIEWPORT_BYTES`) reserves 16.67 MiB for
  the map texture pool, 8 MiB for numeric wind, and 8 MiB for the wind display
  (`WIND_DISPLAY_BYTES`), leaving the remainder (~87.33 MiB) for rasters. Wind
  draws in MapLibre's WebGL2 context; its GPU display holds one
  [lease](../apps/preview/src/features/wind/wind-deck.ts) in the preparation
  budget, and hiding wind keeps any warm 8 MiB numeric cache charged until cleared.
  Sky weather bitmaps in [cloud-layer.ts](../apps/preview/src/features/sky/cloud-layer.ts)
  (up to 48 × 352×256 RGBA8, 16.5 MiB) and
  [rain-cuff-layer.ts](../apps/preview/src/features/sky/rain-cuff-layer.ts)
  (up to 48 × 224×224 RGBA8, 9.19 MiB) lease their pixel bytes from the
  preparation budget at background priority with LRU eviction under pressure, and
  offscreen sky bitmaps evict before active visible fields.
  Numeric wind skips outside tiles via `windMask`/`fineMask` before admission,
  aligns multi-tile span requests to canonical 64-tile stripes (`<= 1 MiB`), keeps
  up to 12 foreground or 4 background requests in flight per load, and
  falls back to overview data if a detail chunk is unavailable.
  The wind display holds one overview height at a time. A height change fetches that
  height's `5,120`-byte chunks and returns the previous height's to the cache,
  before the fetch when the byte budget is full. Chunk responses are gzip
  compressed on send. Budgets charge decoded bytes.
  [Glide](../apps/preview/src/features/glide/README.md) reads several overview
  heights together through the same cache and releases the stack after sampling.
  Its hour rail warms one pin and one frame at a time.
  Raster admission charges each visible and offscreen tile once at RGBA storage;
  large viewports shrink the prepared window.
  The displayed/replacement pair can exceed that estimate when required for a switch.
  With viewport overviews, one transport handle loads up to two coarse tiles at once.
  A rested camera keeps one decoded image per map frame for the active layer.
  Views of at most 800 km² assemble the native source-zoom rectangle plus a 10%
  per-edge margin and a one-pixel gutter; the 391×221 Armenia frame costs
  23.7 MiB across 72 frames. Larger views keep the padded mosaic, within 768 MiB
  and a 4096 px edge. Devices that report at most 4 GiB keep the selected frame and
  its two neighbors. One image source uploads the selected frame. The 24 MiB
  overview reservation still limits how many fine sources stay mounted.
  Fine-source admission can shrink to one.
  Overview retention stops when one fine source and that reservation cannot fit.
  A complete overview remains visible if detailed tiles fail. Time changes with an
  admitted overview window defer cold detail for 100 ms; prepared detail switches immediately.
  The overview queue replaces speculative high-resolution byte prefetch and prepares
  the selected layer before additional fine sources. A pan keeps a covering overview.
  A camera rest outside the padded view waits 400 ms before replacing it.
  Movement during that wait keeps the previous images. Layer, build, and expiry
  changes release decoded overviews. Browsers without WebGL2 keep the raster-only
  path. Background warming prepares each acquired frame's 128×128 RGBA lattice
  (64 KiB per height) on the main thread; selection uploads it instead of
  resampling the native grid. deck.gl draws trails, map-plane barbs and upright
  labels in MapLibre's WebGL2 context; a new field restarts the trails rather
  than blending, and a still map redraws only when a trail step is due.
  The timeline reports how many rested frames are decoded.
  Prepared-source loading shares the two-request prefetch limit. Cold selections
  drop unfinished background sources to release MapLibre's upstream image queue.
  Build expiry drops
  that build's cache. Palette responses stay revalidatable. Build-specific tile,
  manifest, provenance, and TileJSON responses stay immutable until `expiresAt`.
- **Lift map:** one lift view fetches at most 1 MiB of fine or `lift-{stride}`
  chunks (`MOSAIC_VIEW_MAX_BYTES`) and builds a mosaic of at most 2 MiB; a view
  that needs more uses a coarser level. Each mosaic holds a `lift-mosaic` lease in
  the shared preparation budget. The preview keeps up to 8 mosaics, the selected
  one included, for the current build and view, plus up to 64 coarse day-preview
  mosaics; it loads 3 horizon frames as mosaics and only warms the rest, 4 hours
  at a time. A view is the camera padded 20% and snapped to a lattice and a
  quarter zoom level; the two views before the current one stay parked, each
  with up to the same counts of mosaics. Under memory pressure it frees parked
  views, then preview mosaics, then those awaiting release, then retained ones,
  never the one on screen. Convergence lines fetch the next 3 intended hours'
  chunks. Chunks have their own 16 MiB, 4,096-entry cache
  (`MAP_CACHE_CAPACITY_BYTES`) beside the numeric wind cache, leased from the
  same preparation budget.
- **Numeric wind metadata & rate limits:** verified root/frame descriptors and digest indexes
  share a 128-entry, 2 MiB raw cache alongside 32-entry / 256 KiB parsed-root and
  128-entry / 512 KiB parsed-frame caches in
  [wind-data.ts](../apps/api/src/wind-data.ts). Series copy indexes use a
  16-entry, 2 MiB cache in [wind-series.ts](../apps/api/src/wind-series.ts). Cold metadata and chunk reads use
  the existing binary-read queue and allocation pools, bounded per IP by
  `NUMERIC_RATE_LIMITER` at 200,000 requests / 10 s (`SAMPLE_RATE_LIMITER` bounds
  point, profile and route-pack queries and the lift-fallback report at 100,000
  requests / 10 s). Both count Worker cache hits. One device peaks at about
  100–300 point requests per 10 s (a cold visit makes about 25; an offline
  pack's launch and route pages run up to 16 and 3 lanes) and about 5,400
  numeric requests per 10 s on the one-chunk-at-a-time fallback (frame and
  series packs make far fewer). Cloudflare counts per location and eventually,
  so the effective limit is somewhat looser. A limited client retries once
  after `Retry-After` (API) or backs off and cools down (numeric wind). The
  [wind contract](../packages/contracts/src/wind-data.ts) bounds descriptors,
  pages and chunks; serving hashes the selected range against its verified index.
  Batch admission counts the lift pyramid in the 32 KiB frame descriptor: the
  admission reserves 22,544 B for the configured GFS coverage with nine scalar
  fields (including `overview-terrain-m`), and HRDPS, the largest, 29,256 B; a
  dense GFS frame would need about 34 KiB.
  The build layout reads the shared layout pinned by the map-data root. Older
  roots read every map frame descriptor, 8 at a time. A 32-entry, 256 KiB cache
  holds the result or records that frames differ.
- **Manifest cache:** 64 entries, 4 MiB max, bounded by `expiresAt`; 4
  concurrent cold loads. Validated manifest bytes also use the Cache API through
  build expiry. Shared storage entries are scoped to the API origin; each read
  verifies its body digest and each manifest rechecks retained/product binding.
  Successful static product validation follows manifest
  and product identity; retained-entry binding and expiry run on every request.
- **Coverage cache:** 32 entries, 20 MiB max; 2 concurrent cold loads. Verifies
  descriptor and mask SHA-256 digests. Sparse entries include decoded block masks
  and compact sample layouts. Tile requests load only descriptors and tile masks.
  Each caller joining a cold load occupies a `MaterializedReads` waiter slot.
  Point reads use up to four pages when the manifest pins a paged coverage root;
  retained builds and wider queries use the full sparse directory.
  Verified descriptor, sparse and tile mask bytes also stay in the shared storage
  Cache API (`/__av-storage/v1/`) under their SHA-256 with explicit `Cache-Control`
  and a 1 s lookup timeout. A new isolate reads those blobs before R2. The
  in-memory cache remains the hot path. Blob reads and optional background writes
  use the shared allocation pool (optional fills cap at one quarter of the pool
  and hold their permit until Cache API settlement).
  Request-held sparse objects reserve shared allocation bytes until their last
  lease ends, including after cache eviction.
- **PMTiles directory cache:** 256 entries, 2 MiB max (96 B/entry, max 16,384
  entries/directory); 8 concurrent tile reads. Header/root and leaf range bytes
  also use the Cache API, keyed by archive SHA-256, range and ETag through build
  expiry. Tile payloads use the response cache. Identical archive ranges share
  materialized bytes, with 8 active ranges, 128 waiters and the default queue
  and deadline limits in `MaterializedReads`. Cancelling one waiter preserves
  the read for remaining consumers.
- **Binary sample & provenance reads:** 32 concurrent loads; identical range
  reads coalesce and share materialized `Uint8Array` bytes. Up to 128 distinct
  reads wait FIFO and 192 callers may wait in total. Each V5 point request
  starts at most 8 numeric reads concurrently across scalar and profile
  ranges. The 15 s deadline includes queue time.
- **Memory & response pools:** 32 MiB shared stream/verification pool (provenance
  reserves from verified object length) and 16 MiB outgoing response pool (4×
  body size reserved until client and Cache API streams settle). Live bodies
  measured 2026-12-06: receipts ≤ ~0.3 MB, run indexes 5–18 KB, packs ≤ 512 KiB;
  a body at the 4 MiB provenance cap would reserve the whole pool.
  Operations time out after 15 s.
  Requests exceeding any pool or concurrency limit return uncached HTTP 503.

Per-object byte caps: pointer 128 KiB, manifest 512 KiB, coverage descriptor
128 KiB, coverage tile bitset 512 KiB, provenance 4 MiB, PMTiles range 1 MiB,
combined sample ranges 256 KiB. Sparse coverage is admitted only when decoded
masks, indexes, tiles and metadata fit the 20 MiB cache entry bound and the
shared in-flight pool. Version-5
scalar/profile objects are at most 64 MiB; point requests read bounded ranges
from them. Build admission and assembly enforce aggregate numeric bytes through
[`BUILD_BUDGETS`](../apps/batch/src/capacity.ts).
JSON structural token caps: 32,768 for manifests and series copy indexes, 8,192 for other metadata,
262,144 for provenance, max depth 32, max 256 keys/elements per container. Request URLs cap
at 16 KiB.

Publication compacts scalar hours into serving groups in
[serving-groups.ts](../apps/batch/src/serving-groups.ts). V5 `/sample` and
`/samples` can split cell spans into row spans or selected records to fit the
combined byte budget. `/profile` charges each scalar or profile group's
contiguous span from its first selected channel to its last for the nearest
covered native cell.

`/route-pack` samples the centres of one 16 × 16 block of the route grid (the
fine grid, else the native one) × one local day of frames (24 at most) × the
route layers with the `/samples` reader. Ranges within 64 KiB join, so a pack
reads one range per shard under a 4 MiB budget. A day can span two 24-frame
shard groups: a WRF-NZ Alps pack reads about 0.8 MB from each. Samples stream
into typed arrays: a fully covered 24-frame fixture pack across two groups
takes about 70 ms and under 20 MB of heap in Node. Clients
reduce the cells around a point as `/samples` does and reject packs over
[`MAX_ROUTE_PACK_BYTES`](../packages/contracts/src/route-pack.ts). Packs are
immutable per build, so the edge and the browser serve repeats.

`/route-packs` answers several blocks of one day at once, within
[`ROUTE_PACKS_MAX_BYTES`](../packages/contracts/src/route-pack.ts): two full
24-frame packs, more of a short day. Each pack is read from and kept in the
response cache `/route-pack` uses, two built at a time, so a request holds
no more reads than two `/route-pack` requests and the routes share what
either built. An offline download waits for one answer where it waited for
several; the planner itself reads single packs.

Profile responses cap JSON at 1 MiB. The point loader uses `maxProfileFrames`
to page the selected fields and native levels under the server's response
estimate, partitions multi-group profile series into canonical pages of one
scalar group and at most six profile groups, and fetches those pages
concurrently. See [point-products.ts](../packages/contracts/src/point-products.ts).
GFS publishes 72 point frames: 40 map frames to 72 h, one profile group each,
then 32 3-hourly outlook frames to 168 h in 8 groups of 4. Its full horizon is
9 of the loader's 16 pages. A cold 40-frame `/profile` at one cell measured
42-46 R2 reads and 2.1-4.7 s against production on 2026-12-10.
The deploy and health probes use all 27 native layers over 21 levels.
[Smoke checks](../scripts/smoke-api.ts) page those 72 frames as 62 + 10.
[Health timing](../scripts/monitor-health.ts) records the first successful
page's time to headers.

### GFS profile replay

```sh
AV_PROFILE_BENCH=1 pnpm test apps/api/test/profile.test.ts -t 'replays cold' --disableConsoleIntercept
```

The [local Worker replay](../apps/api/test/profile.test.ts) adds 10 ms per
physical bucket read. Each trial starts with empty caches. Values are cold /
exact repeat p50 ms over 20 trials after warmup (Node 22.23.4, 2026-12-15).
Transfer drains the in-process body. Decode includes JSON and schema validation.

| Request | Frames | Cold reads | Body B | TTFB | Transfer | Decode |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Selected hour | 1 | 7 | 6,444 | 76.1 / 0.33 | 0.03 / 0.03 | 0.12 / 0.08 |
| Windgram page | 6 | 12 | 33,916 | 79.4 / 0.29 | 0.02 / 0.03 | 0.34 / 0.28 |
| Map horizon | 40 | 47 | 236,769 | 133.8 / 0.36 | 0.08 / 0.06 | 2.02 / 1.99 |
| Health first | 62 | 54 | 366,365 | 148.6 / 0.37 | 0.10 / 0.07 | 2.93 / 2.95 |
| Health tail | 10 | 9 | 59,870 | 79.2 / 0.38 | 0.04 / 0.03 | 0.75 / 0.68 |

All layouts hit the response cache on 20/20 repeats and 0/20 cold requests.
Moving within the donor cell with a fresh bucket binding missed the response
cache but reused immutable data. Both warm paths made zero physical reads.

[Each donor range](../apps/api/src/profile.ts) used a distinct object, leaving
nothing adjacent to combine in the reader. Grouping 1 / 2 / 4 map frames per
profile object cut the 40-frame read count to 47 / 27 / 17 and cold TTFB to
134 / 102 / 89 ms. The selected hour held at 7 reads and 76 / 79 / 76 ms.
ETags and range bytes matched per request. The largest span total was 28,444 B.

A separate [point loader](../packages/client/src/client-point.ts) replay
isolated all 72 frames of profile traffic with the same delay. The layouts
used 9 / 6 / 4 pages and 57 / 38 / 28 cold reads. Median completion through
decode was 106 / 99 / 94 ms cold and 5.3 / 4.5 / 3.3 ms warm. Parallel pages
hide much of the read cost. Keep the layout until a publisher trial measures
[shard scheduling](../apps/batch/src/whole-domain/capacity.ts), peak memory
under the [110 MiB model](#memory-envelope) and live first-hour latency.

## Flying sites

The preview loads [site tiles](../apps/preview/src/features/sites/README.md)
for the view and half a view around it, at most 24 per move, nearest the
centre first. A tile is at most 28 KB gzip (the largest is 27.6 KB)
([site-catalog.test.ts](../apps/preview/src/features/sites/site-catalog.test.ts))
and immutable in the browser cache. The page keeps the names and 16 bytes of
coordinates per launch of the tiles it has loaded. Launch search loads its
index once, when the pointer or focus reaches its button: at most 280 KB gzip
(273 KB measured: 14,627 named launches with region, altitude and English
name, 1,614 regions, 2,100 towns), immutable like the tiles.

## Memory envelope

For 20 concurrent requests, the conservative modeled Worker footprint is
**110 MiB**. The previous 96 MiB local test gate predates the larger coverage
cache; full Worker memory measurements for this configuration remain pending.

- 32 MiB isolate caches (bounded under a 32 MiB combined ceiling: 512 KiB pointer, 4 MiB manifest, 20 MiB coverage, 2 MiB PMTiles directories, 3 MiB wind metadata [2 MiB verified objects, 256 KiB parsed roots, 512 KiB parsed frames, 256 KiB layouts], 2 MiB wind series indexes, 512 KiB donor-cell profiles)
- 32 MiB active stream and verification buffers
- 16 MiB outgoing response reservations
- 8 MiB transient parsed metadata and directory structures
- 22 MiB Worker runtime and stack headroom

The Worker bundle is 419 KB minified (120 KB gzip) and loads in Node with
5.6 MiB of heap. `pnpm --filter @av/api build` fails above 760,000 B of
unminified `dist/index.js` (719 KB measured) or when it holds classic zod.

## Runtime and load checks

`pnpm test:integration apps/api` includes a local `workerd` coalescing test verifying that 8
concurrent requests share a single R2 read and complete if the initiating client
disconnects.

Response headers `X-Av-R2-Reads`, `X-Av-R2-Bytes`, `X-Av-Cache-Hits`,
`X-Av-Coalesced` and `X-Av-Response-Cache` report storage and cache activity.
For front-cached tiles, these headers and `Server-Timing` describe the fill.
Use `Cf-Cache-Status` and `Age` to identify reuse; the health probe omits fill
counters on reused tiles. Deployment verifies a front-cache hit for each model.
`Server-Timing` reports total Worker wall time, pinned manifest admission
(`admit`), and elapsed time spent waiting on R2 reads owned by the request
(`r2`). Overlapping waits count once. The health probe records these spans.
Measure decode CPU locally because the deployed Worker clock advances on I/O.
Set `AV_REQUEST_METRICS=true` for structured route logs.
`AV_RESPONSE_CACHE=off` disables response and shared storage (`/__av-storage/v1/`)
Cache API reuse (pointers, manifests, coverage blobs, wind metadata and archive
ranges); isolate-local caches remain enabled.

Sustained load tests run for 5 minutes per cache mode (`AV_RESPONSE_CACHE=on` vs
`off`) at 10 req/s (90% tiles, 4% samples, 6% metadata, max 20 concurrent,
3,000 total requests), recording p50/p95 latency, cache hit rates, and local
`Runtime.getHeapUsage` samples every 100 ms.
