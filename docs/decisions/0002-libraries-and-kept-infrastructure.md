# 0002. Libraries for generic infrastructure, and what stays in the repository

**Status:** accepted, 2026-11-24; updated 2026-12-15

## Context

The repository carried its own caches, retry loops, worker pools, schedulers and
contouring. Each copy is code to maintain and test. The owner wants the code to
cover forecast work and to use maintained libraries or the platform for the rest.

## Decision

Adopted:

| Concern | Library | Where |
|---|---|---|
| API serving caches (entries, bytes, absolute expiry) | `lru-cache` 11 | `apps/api/src/resources.ts` `ByteCache`; batch validation and terrain caches |
| R2 storage | `@aws-sdk/client-s3` | Batch storage and archive reads, listings and conditional writes |
| Retries with backoff, predicates and cancellation | `p-retry` 9 | batch source, R2, NOAA and terrain transports, archive R2 requests; publication and smoke scripts; browser wind and raster reads. Loops that retry every failure pass errors through `apps/batch/src/retriable.ts`, because p-retry stops on unrecognised `TypeError`s and non-Error throws |
| Conditional requests (`If-None-Match`, weak comparison) | `fresh` | `apps/api/src/http.ts` `finish()` |
| Bounded concurrent maps | `p-map` 7 | `apps/api/src/resources.ts` `mapBounded`: frame and series packs, frame layouts, point ranges, `route-packs`. The API aborts remaining reads on failure. The archive uses it for compaction discovery and shard ranges |
| Fixed concurrency shared by many callers | `p-limit` 7 | `apps/batch/src/split-grib/stac-stage.ts`: MeteoSwiss object reads and STAC lookups per session |
| Unused files, exports and dependencies | `knip` | `pnpm knip`, part of `pnpm verify` |
| Screenshot parity | `pixelmatch`, `pngjs` | `scripts/visual-check.ts` |
| Filled bands on the windgram's uneven time axis | `d3-contour` | `packages/windgram/src/windgram-isobands.ts` |
| Airspace geometry: validity, inset label lines, largest inscribed circle | `jsts` 2 | `scripts/airspace.ts` (build only) |
| Airspace vector tiles: clip, simplify, encode | `@maplibre/geojson-vt`, `@maplibre/vt-pbf` (MapLibre's own) | `scripts/airspace.ts` (build only) |
| Airspace vector tiles: decode for the charts | `@mapbox/vector-tile`, `pbf` (MapLibre's own) | `apps/preview/src/features/airspace/airspace-query.ts` (lazy); build tests |
| IndexedDB transactions for held builds and offline packs | `idb` 8 | `apps/preview/src/sw/held.ts`, `apps/preview/src/features/packs/` |
| Service-worker shell precaching | `workbox-core`, `workbox-precaching` 7 | `apps/preview/src/sw/sw.ts` (ADR 0006) |
| Claude API calls for the MCP question set | `@anthropic-ai/sdk` | `apps/mcp/eval/` (dev only) |

Kept, with the gap that blocks the library:

| Code | Candidate | Gap |
|---|---|---|
| `cached()`/`finish()` in `apps/api/src/http.ts` | `hono/cache`, `hono/etag` | `hono/cache` skips HEAD, clones the whole body and returns hits before our freshness, expiry and metrics checks. `hono/etag` answers 304 without releasing the original body and its memory reservation, and drops the CORS headers |
| Route table `apps/api/src/routes.ts`, checked by `get()` in `index.ts`; `openapi.ts` writes the document through zod's `z.toJSONSchema` | `@hono/zod-openapi` | It calls `extendZodWithOpenApi(z)` at load, which keeps all of zod and its 64 locales in the Worker: 338 KB more minified bundle and 22 ms more Node import time |
| `MaterializedReads` in `apps/api/src/resources.ts`: keyed coalescing, FIFO queue, deadlines | `p-queue`, `p-limit` | Their timeouts free the slot while the R2 `get()`, which cannot be cancelled, keeps running; neither coalesces by key or shares one result among waiters; Workers has no per-isolate admission |
| Body leases in `apps/api/src/resources.ts` (`createBoundedResponse`, `forkResponseForCache`) | Workers runtime limits | Workers accounts no response memory; one lease covers a body and both Cache API tee branches until every branch settles |
| `apps/api/src/storage-cache.ts` | Cache API alone | Keeps the millisecond deadline and source ETag beside each entry, and checks each hit's SHA-256 so a poisoned or torn entry is refetched. The check costs about 3.6 ms per 4 MiB entry |
| `client-request-scheduler.ts` | `p-queue` | Admission is weighted by bytes and held until the body is read; the queue is bounded and promotes requests in place |
| Archive `readBytes` in `apps/archive/src/r2-store.ts` | SDK `transformToByteArray` and default `streamCollector` | Both collect the whole response. Archive reads enforce the caller’s byte limit during transfer and cap each listing at 16 MiB before XML decoding. |
| R2 pagination in `apps/batch/src/storage.ts` and `apps/archive/src/r2-store.ts` | `paginateListObjectsV2` | The paginator sends each page itself, so a page cannot take the p-retry predicate and backoff every other R2 request uses; the loop also bounds pages and rejects a repeated token |
| `apps/batch/src/split-grib/codec/ccsds.ts`, the CCSDS (DRT 5.42) decoder for ICON and ICON-EU | libaec, `@azohra/meteo.grib` | No maintained libaec build for Node without a native addon; `@azohra/meteo.grib` 0.1.4 decodes 5.0, 5.2, 5.3 and 5.40 only. libaec 1.1.8 vectors in `codec/ccsds-vectors.json` pin each coding option |
| `apps/batch/src/concurrent.ts` | `p-map` | `p-map` rejects while other tasks still run; callers rely on every in-flight task settling first |
| Derive worker pool | `piscina` | [Each worker](../../apps/batch/src/whole-domain/derive-pool.ts) owns a partition of the shared output. Every job runs on all partitions. |
| Small browser `Map` caches through `apps/preview/src/platform/lru.ts` (`lruGet`, `lruSet`) | `lru-cache` | 4 to 256 entries whose evicted values need no release; the library costs about 6 KB gzip per bundle. Caches that release data on eviction (`rain-field-source.ts`, the client's raster and wind caches) evict by hand, and `@av/client` and `@av/windgram` keep their own small caches. The Node-only caches in `apps/batch/src/validate.ts` and `terrain/local-store.ts` use it |
| `apps/preview/src/app/dismiss-stack.ts`, one stack for Escape and tap-away over `<details>` popovers | Popover API (`popover`, light dismiss) | Placing a popover beside its button needs CSS anchor positioning, which is newer than the preview's browser floor; `<details>` keeps the popovers in flow |
| `apps/preview/src/features/packs/pack-pool.ts`, download lanes that widen while throughput rises | `p-limit`, `p-queue` | Both run a fixed concurrency; offline packs need the count to follow the connection and stop on the first failure |
| `packages/client/src/client-contours.ts`, one marching-squares routine for map isobars, cloud and rain edges and Convergence lines | `d3-contour` | `d3-contour` emits closed polygons with border artefacts for lines and has no validity mask or centre-based saddle choice |

## Consequences

- One retry vocabulary in Node and browser code. Each call site keeps its own predicate.
- `lru-cache` adds about 6.8 KB gzip to the Worker. Zero-byte entries count as one byte.
- p-retry backoff grows by its factor per attempt with jitter of ×1 to ×2; the Node loops used ×0.5 to ×1.5, the browser wind reads ×0.85 to ×1.15.
- Browser retries (`client-wind-transport.ts`) use `p-retry` too.
  Demoted wind requests re-run outside p-retry without spending a retry, because
  p-retry checks its retry budget before any predicate.
- Two issues found while reviewing the kept code are fixed: cloud and rain edges
  now share the isobar routine, so saddles join the right corners, and `finish()`
  compares `If-None-Match` weakly through `fresh`, so a `W/` tag revalidates to 304.

## Revisit when

A kept row's gap closes in the library, or the code it protects is rewritten.
New infrastructure needs a record here naming the library it beats.
