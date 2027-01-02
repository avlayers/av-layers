# 0002. Libraries for generic infrastructure, and what stays in the repository

**Status:** accepted, 2026-11-24; updated 2027-01-02

## Context

The repository carried its own caches, retry loops, worker pools, schedulers and
contouring. Each copy is code to maintain and test. The owner wants the code to
cover forecast work and to use maintained libraries or the platform for the rest.

## Decision

Adopted:

| Concern | Library | Used by |
|---|---|---|
| API serving caches (entries, bytes, absolute expiry) | `lru-cache` 11 | `ByteCache` in the API; validation and terrain caches in the batch |
| R2 storage | `@aws-sdk/client-s3` | Batch storage and archive reads, listings and conditional writes |
| Retries with backoff, predicates and cancellation | `p-retry` 9 | batch source, R2, NOAA and terrain transports, archive R2 requests; publication and smoke scripts; browser wind and raster reads. Loops that retry every failure pass errors through `retriable`, because p-retry stops on unrecognised `TypeError`s and non-Error throws |
| Conditional requests (`If-None-Match`, weak comparison) | `fresh` | `finish()` in the API |
| Bounded concurrent maps | `p-map` 7 | `mapBounded` in the API: frame and series packs, point ranges, `route-packs`. The API aborts remaining reads on failure. The archive uses it for shard ranges, sibling checks, station feeds, and XC files |
| Fixed concurrency shared by many callers | `p-limit` 7 | MeteoSwiss object reads and STAC lookups per session |
| Unused files, exports and dependencies | `knip` | `pnpm knip`, part of `pnpm verify` |
| Fixed CSS sizes and weights | PostCSS 8 and `postcss-value-parser` 4 | [Build both apps](../../scripts/fixed-metrics.ts) with numeric root tokens inlined across stylesheets |
| Screenshot parity | `pixelmatch`, `pngjs` | `pnpm visual-check` |
| Filled bands on the windgram's uneven time axis | `d3-contour` | `@av/windgram` |
| Airspace geometry: validity, inset label lines, largest inscribed circle | `jsts` 2 | The airspace build |
| Airspace vector tiles: clip, simplify, encode | `@maplibre/geojson-vt`, `@maplibre/vt-pbf` (MapLibre's own) | The airspace build |
| Airspace vector tiles: decode for the charts | `@mapbox/vector-tile`, `pbf` (MapLibre's own) | v1's charts (lazy); build tests |
| IndexedDB transactions for held builds and offline packs | `idb` 8 | v1's packs and service worker |
| Service-worker shell precaching | Browser Cache API | Both fronts and Launches ([0006](0006-service-worker.md)) |
| Claude API calls for the MCP question set | `@anthropic-ai/sdk` | The evaluation in `@av/mcp` (dev only) |

Kept, with the gap that blocks the library:

| Code | Candidate | Gap |
|---|---|---|
| `cached()` and `finish()` in the API | `hono/cache`, `hono/etag` | `hono/cache` skips HEAD, clones the whole body and returns hits before our freshness, expiry and metrics checks. `hono/etag` answers 304 without releasing the original body and its memory reservation, and drops the CORS headers |
| The API's route table, which also writes the OpenAPI document through zod's `z.toJSONSchema` | `@hono/zod-openapi` | It calls `extendZodWithOpenApi(z)` at load, which keeps all of zod and its 64 locales in the Worker: 338 KB more minified bundle and 22 ms more Node import time |
| `MaterializedReads`: keyed coalescing, FIFO queue, deadlines | `p-queue`, `p-limit` | Their timeouts free the slot while the R2 `get()`, which cannot be cancelled, keeps running; neither coalesces by key or shares one result among waiters; Workers has no per-isolate admission |
| Body leases (`createBoundedResponse`, `forkResponseForCache`) | Workers runtime limits | Workers accounts no response memory; one lease covers a body and both Cache API tee branches until every branch settles |
| `matchStorageBytes`, `storeStorageBytes` | Cache API alone | Keeps the millisecond deadline and source ETag beside each entry, and checks each hit's SHA-256 so a poisoned or torn entry is refetched. The check costs about 3.6 ms per 4 MiB entry |
| `sharedPointer` in `apps/api/src/pointer-copy.ts` | Workers Cache alone, `caches.default` | `caches.default` entries reach few isolates in a data center ([#2529](https://github.com/avlayers/av-layers/issues/2529)). A Workers Cache miss runs the loopback, often at an upper tier, so the read is hedged with R2 |
| Browser forecast tiles and requests | `lru-cache`, MapLibre tile cache | Use the [MapLibre active and idle split](https://github.com/maplibre/maplibre-gl-js/blob/main/src/tile/tile_manager.ts) and [deck.gl byte limits](https://deck.gl/docs/api-reference/geo-layers/tile-layer). Only idle tiles are LRU candidates. Reclaim shares the same byte leases as active readers. MapLibre owns map tile IDs. A generic weighted LRU would still need a separate owner for pinned entries, lazy slots and shared fills. Keep the existing ordered Map and Set, with one idle eviction path in `WindDataCache`. |
| `createForecastRequestScheduler` | `p-queue` | Admission is weighted by bytes and held until the body is read; the queue is bounded and promotes requests in place |
| `readBytes` in the archive | SDK `transformToByteArray` and default `streamCollector` | Both collect the whole response. Archive reads enforce the caller’s byte limit during transfer and cap each listing at 16 MiB before XML decoding. |
| R2 pagination in the batch and the archive | `paginateListObjectsV2` | The paginator sends each page itself, so a page cannot take the p-retry predicate and backoff every other R2 request uses; the loop also bounds pages and rejects a repeated token |
| `decodeCcsdsSamples`, the CCSDS (DRT 5.42) decoder for ICON and ICON-EU | libaec, `@azohra/meteo.grib` | No maintained libaec build for Node without a native addon; `@azohra/meteo.grib` 0.1.4 decodes 5.0, 5.2, 5.3 and 5.40 only. Vectors from libaec 1.1.8 pin each coding option |
| `runConcurrent` | `p-map` | `p-map` rejects while other tasks still run; callers rely on every in-flight task settling first |
| Derive worker pool | `piscina` | Each worker owns a partition of the shared output. Every job runs on all partitions. |
| Small browser `Map` caches (`lruGet`, `lruSet`) | `lru-cache` | 4 to 256 entries whose evicted values need no release; the library costs about 6 KB gzip per bundle. Caches that release data on eviction (rain, raster, wind) evict by hand, and `@av/client` and `@av/windgram` keep their own small caches. The Node-only caches of the batch use it |
| `createDismissStack`, one stack for Escape and tap-away over `<details>` popovers | Popover API (`popover`, light dismiss) | Placing a popover beside its button needs CSS anchor positioning, which is newer than the preview's browser floor; `<details>` keeps the popovers in flow |
| `pool`, the download lanes of a pack, that widen while throughput rises | `p-limit`, `p-queue` | Both run a fixed concurrency; offline packs need the count to follow the connection and stop on the first failure |
| `contourLines`, one marching-squares routine for map isobars, cloud and rain edges and Convergence lines | `d3-contour` | `d3-contour` emits closed polygons with border artefacts for lines and has no validity mask or centre-based saddle choice |

## Consequences

- One retry vocabulary in Node and browser code. Each call site keeps its own predicate.
- `lru-cache` adds about 6.8 KB gzip to the Worker. Zero-byte entries count as one byte.
- p-retry backoff grows by its factor per attempt with jitter of ×1 to ×2; the Node loops used ×0.5 to ×1.5, the browser wind reads ×0.85 to ×1.15.
- Browser retries use `p-retry` too. Demoted wind requests re-run outside
  p-retry without spending a retry, because p-retry checks its retry budget
  before any predicate.
- Two issues found while reviewing the kept code are fixed: cloud and rain edges
  now share the isobar routine, so saddles join the right corners, and `finish()`
  compares `If-None-Match` weakly through `fresh`, so a `W/` tag revalidates to 304.

## Revisit when

A kept row's gap closes in the library, or the code it protects is rewritten.
New infrastructure needs a record here naming the library it beats.
