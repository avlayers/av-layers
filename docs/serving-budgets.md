# Serving resource budgets

The API bounds concurrent requests, R2 range reads, cache memory, and response
allocations in [apps/api/src/resources.ts](../apps/api/src/resources.ts). Limits
apply across all grids touched by a request.

## API caches and concurrency

| Cache / pool | Capacity | Concurrency / TTL | Notes |
| --- | --- | --- | --- |
| Front cache (Workers Cache) | Edge-managed | Up to 1 day, capped by build expiry (`must-revalidate`) | [Front-cache hits](../apps/api/src/http.ts) for map data, series, launches, XC tiles, route packs and ridge assets skip Worker execution. [Launch history](operations.md#launch-file) stays to the end of the UTC hour |
| Pointer cache | 32 entries, 512 KiB | 15 s positive / 5 s unavailable | Shared via Cache API; build-ID miss coalesces refresh at 1 req/s |
| Discovery response cache | Shared response pool | Remaining pointer/build TTL | Catalog, latest, and retained-run lists; ETags with browser revalidation |
| Manifest cache | 64 entries, 4 MiB | 4 cold loads; build expiry | Cache API stores verified bytes; digest and retained binding recheck on read |
| Coverage cache | 48 entries, 22 MiB | 2 cold loads | Verifies SHA-256; [point reads](../apps/api/src/coverage.ts) use up to 4 pages or the full directory; Cache API `/__av-storage/v1/` (1 s timeout) |
| Wind metadata cache ([wind-data.ts](../apps/api/src/wind-data.ts)) | 1.5 MiB raw, 256 KiB roots, 512 KiB frames, 256 KiB layouts | Shared binary-read queue | Series copy indexes: 16 entries, 1.5 MiB ([wind-series.ts](../apps/api/src/wind-series.ts)) |
| [Route airspace](../apps/api/src/xc-estimate.ts) | 128 KiB tile keys, 384 KiB decoded tiles | 1 h TTL; per airspace release | Two concurrent fetches; unknown-length bodies grow from 16 KiB up to 512 KiB |
| Launch & XC file indexes ([launches.ts](../apps/api/src/launches.ts), [xc.ts](../apps/api/src/xc.ts)) | 384 KiB + 128 KiB | Shared binary-read queue | A tile is one more range read, at most 2 MiB |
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
  Cache API lookup. `NUMERIC_RATE_LIMITER` covers map data, series, launches,
  launch history and XC tiles (200k requests per 10 s). `SAMPLE_RATE_LIMITER` covers samples, profiles,
  transects, route packs, route estimates and lift fallback reports (100k per 10 s).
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
- **Route estimates** ([xc-estimate.ts](../apps/api/src/xc-estimate.ts)):
  `/route-estimate` checks a 250 km radius for the selected daylight
  frames and trailing hour. A timed request starts at the preceding
  daylight frame if it falls between frames. No weather reads after
  sunset. Weather and airspace share eight I/O slots and 768 operations
  per cold estimate. The 12 s deadline and deterministic solver step cap cover
  reads and solver checkpoints (503 on timeout or budget overrun).
  - All configured models use [compact inputs](operations.md#xc-file).
    The [reader](../apps/api/src/xc-weather.ts) shares the 1.5 MiB wind
    object cache for the directory (512 KiB maximum) and reads four
    ranges at a time. Global tiles cover 16×16 cells and 24 hours (256 KiB
    per range). Regional tiles cover 32×32 cells and 6 native or 4 pooled
    hours. Adjacent records share a range up to 512 KiB. Each record
    inflates to at most 320 KiB. Only one selected time window occupies
    the 8 MiB optional pool shared with the hourly copy. On current
    grids the largest such selection is under 3.8 MiB.
    Missing data or a full pool uses the previous readers. Pruning
    mid-request restarts at the first hour within the same deadline. Invalid digests
    or source identity fail the request. `Server-Timing` names the
    selected copy (`route-weather` or `series`).
  - `AV_ROUTE_SERIES` lists models eligible for the [existing hourly
    copy](operations.md#series-copy), initially `gfs,icon-eu`. Remove a
    model or clear the setting to revert on the next deployment. Each
    [selection](../apps/api/src/xc-series.ts) shares verified ranges for
    identical tile runs within a window of at least three requested
    frames covering at least a third of its hours. The reader reserves
    retained bytes against the shared optional pool (8 MiB total).
    Sparse selections, missing or pruned copies and full pools use the
    frame reader. Invalid digests fail the request.
  - The frame reader loads static terrain once and joins same-page
    spans across gaps up to 512 KiB (1 MiB per span).
  - The Worker caches canonical answers by run, location, wing, time,
    mode, launch altitude and airspace release. Launch names decorate
    the result (1 MiB JSON limit). Browser and CDN responses use
    `no-store` because the public URL omits the airspace release.
    After sunset the Worker can still warm the configured index
    and tiles (512 KiB each, two concurrent, 1 h isolate TTL). Unencoded
    airspace bodies with a declared length and verified bucket ranges
    reserve only their exact bytes; compressed or unknown-length bodies grow
    from 16 KiB under the 512 KiB ceiling. A daylight
    request with missing or malformed required airspace returns an
    uncached 503. An index with no tiles in the window is valid.
- **Profile paging** ([point-products.ts](../packages/contracts/src/point-products.ts)):
  JSON responses cap at 1 MiB. [API probes](../scripts/smoke-api.ts) page
  with `maxProfileFrames` for the published level and layer counts.
  The [point loader](../packages/client/src/client-point.ts) also groups
  pages by scalar shard, targeting up to six profile groups per page within
  the 16-page limit. The [104-frame fixture](../packages/client/src/client-point.test.ts)
  takes 15 profile pages.

## Browser client budgets

These are v1's ([apps/preview](../apps/preview/README.md)).
[server.ts](../packages/feed/src/live/server.ts) sets v2's request and memory limits.

| Subsystem | Limits | Owner |
| --- | --- | --- |
| Request scheduler | 24 active and 24 MiB in flight by default (`VITE_FORECAST_REQUESTS` sets both to 16, 24 or 32), 64 queued, 4 slots and 4 MiB reserved for foreground | [client-request-scheduler.ts](../packages/client/src/client-request-scheduler.ts), [services.ts](../apps/preview/src/app/services.ts) |
| Preparation memory budget | 128 MiB on devices reporting up to 4 GiB, 256 MiB otherwise, 24 MiB foreground reserve | [memory-budget.ts](../apps/preview/src/app/memory-budget.ts) |
| Lift and Field mosaics | <= 1 MiB fetch (`MOSAIC_VIEW_MAX_BYTES`), <= 2 MiB mosaic; <= 8 active mosaics (3 horizon loaded, rest warmed 4 at a time), <= 64 coarse mosaics, 2 parked views; 16 MiB / 4,096-entry chunk cache; shared by Lift and other Fields | [lift-map-overlay.ts](../apps/preview/src/features/lift-map/lift-map-overlay.ts) |
| Numeric wind & gusts | 32 MiB / 4,096-entry wind cache, 8 MiB GPU display lease, up to 12 foreground / 4 background requests per load (64-tile stripes <= 1 MiB); 2 MiB / 256-entry launch-gust cache | [client-wind-transport.ts](../packages/client/src/client-wind-transport.ts), [wind-deck.ts](../apps/preview/src/features/wind/wind-deck.ts), [launch-gust.ts](../apps/preview/src/features/sites/launch-gust.ts) |
| Ridge | Up to 64 decoded terrain tiles (36.25 MiB) across both levels, a 1 MiB index on first refinement, one hour preparing at a time. Optional z11 reads cover up to 16 visible tiles after the selected view settles. Up to 32 indexed images including pending wind grids (14 B per sample) within 32 MiB or 20% of the background budget, whichever is smaller. One active RGBA image, ≤ 4096 px per edge. | [ridge-field.ts](../apps/preview/src/features/ridge/ridge-field.ts) |
| XC reach | One decoded `0/0/0` overview tile plus up to 6 cached `5/x/y` detail tiles (<= 2 MiB wire, <= 32 MiB decoded raw each via `XC_TILE_RAW_BYTES`), reserved by exact decoded size (`xcTileBytes`) under `preparationBudget`, plus one active viewport `ImageData` (<= 640×640 RGBA8, ~1.6 MiB); released on deactivation. See XC reach notes below. | [xc-field.ts](../apps/preview/src/features/xc/xc-field.ts), [xc-file.ts](../packages/contracts/src/xc-file.ts) |
| Sky bitmaps (LRU) | Clouds <= 16.5 MiB (48 × 352×256 RGBA8); rain cuffs <= 9.19 MiB (48 × 224×224 RGBA8) | [cloud-layer.ts](../apps/preview/src/features/sky/cloud-layer.ts), [rain-cuff-layer.ts](../apps/preview/src/features/sky/rain-cuff-layer.ts) |
| 3D basin (Snowglobe) | <= 16 Mercator tiles per pass across DEM, satellite, and ridge (single `z11` satellite pass on mobile/cellular, zero offline or on `Save-Data` / `2G`); <= 16 cached DEM tiles (<= 8 MiB), shared `SiteCatalog` site tiles, and <= 16 cached 3D frames (`64×64×48` `RG8` cloud volumes + `64×64` lift/climb/LCL grids, <= 8 MiB total), freed on close; single-frame on-demand `/samples` (`2` requests per hour with `100 ms` scrub debounce) | [snowglobe-view.tsx](../apps/preview/src/features/snowglobe/snowglobe-view.tsx), [snowglobe-tiles.ts](../apps/preview/src/features/snowglobe/snowglobe-tiles.ts), [snowglobe-data.ts](../apps/preview/src/features/snowglobe/snowglobe-data.ts) |

Under memory pressure, lift mosaics evict parked views, then previews, then
pending-release, then retained, keeping the active frame.
[Glide](../apps/preview/src/features/glide/README.md) shares the wind cache and
warms one pin/frame at a time.

### XC reach decoded tile budgets

`XC_TILE_RAW_BYTES` ([xc-file.ts](../packages/contracts/src/xc-file.ts)) caps
decompressed 4-polar `AXC1` tiles at **32 MiB** (wire cap stays `<= 2 MiB` via
`XC_TILE_BYTES`). Exact measured summer-solstice decoded raw sizes (4 polars,
with bearing planes):

- `ICON-EU`: 100 active frames — `180×86` overview **19.21 MiB**, `128×128`
  detail **20.33 MiB**; 120 active frames — overview **23.05 MiB**, detail
  **24.39 MiB** (headroom to 157 active frames on `128×128`).
- `GFS`: 100 active frames — `180×60` overview **13.40 MiB**, `48×48` detail
  **2.86 MiB**; 120 active frames — overview **16.08 MiB**, detail **3.43 MiB**.

Client and Worker memory guards:

- **v1 Preview** ([xc-field.ts](../apps/preview/src/features/xc/xc-field.ts),
  [xc-install.tsx](../apps/preview/src/features/xc/xc-install.tsx)):
  `overviewLease` reserves foreground priority and invokes cache/overlay relief
  (evicting unreferenced wind/map/gust chunks, then sky/overlay pressure) when
  warm background caches plus the 8 MiB foreground Wind display lease leave less
  than the overview tile size free on a 4 GiB / 128 MiB device. Detail tiles
  load at `<= 2` concurrent fetches/inflates and evict oldest tiles under
  `backgroundLimit` pressure. Offline pack sync
  ([pack-xc.ts](../apps/preview/src/features/packs/pack-xc.ts)) serializes tile
  validation to 1 lane and drops decoded `XcTile` buffers before Cache API
  writes.
- **v2 Feed** ([tiles.ts](../packages/feed/src/live/xc/tiles.ts)):
  `xc-overview` caches `max: 1` tile, `xc-detail` bounds concurrency to
  `atOnce: 2`, and on memory-constrained devices (e.g., 2 GiB / 64 MiB total
  where a 20–24 MiB detail tile cannot fit beside the overview and map/wind)
  budget-denied detail tiles stay cleanly on the coarse overview without
  entering a retry fetch/inflate loop.
- **MCP Worker** ([reach.ts](../apps/mcp/src/reach.ts),
  [server.ts](../apps/mcp/src/server.ts)): `slot(..., true)` serializes `reach`
  to 1 concurrent tile decode per isolate so transient inflate buffers stay
  within the 128 MiB Cloudflare Worker isolate limit.
- **Deploy order**: deploy `32 MiB` decoders (`apps/preview`, `apps/web`,
  `apps/mcp`) before enabling `> 79` active frames in `apps/archive` or
  `models.json`.

## Flying sites

Preview loads [site tiles](../apps/preview/src/features/sites/README.md) for the
viewport plus half a view around it (up to 24 tiles per move).
[Catalog tests](../apps/preview/src/features/sites/site-catalog.test.ts)
cap each tile at 33 KB gzip and the search index at 280 KB gzip.

## Memory envelope

Budget **110 MiB** for 20 concurrent requests. The [local replay](#local-replay)
checks a small working set. Production coverage sizing remains in #401.

- 32 MiB isolate caches (pointer 512 KiB, manifest 4 MiB, coverage 22 MiB,
  wind metadata 2.5 MiB, route airspace 512 KiB, wind series indexes 1.5 MiB, launch indexes 384 KiB, XC indexes 128 KiB, donor-cell
  profiles 512 KiB)
- 32 MiB active stream and verification buffers
- 16 MiB outgoing response reservations
- 8 MiB transient parsed metadata
- 22 MiB Worker runtime and stack headroom

`pnpm --filter @av/api build` fails above 1,005,000 B unminified `dist/index.js`
(about 979,000 B / 225 KiB gzip on `main` with XC tiles, compact route weather, retained-map cache binding, launch-history pair checks, and route-estimate safety/TTL guards; headroom covers #1802 alpine pooling and #1803 unflyable diagnostics/OpenAPI) or if classic zod enters the bundle.
`pnpm --filter @av/mcp build` fails above 950,000 B minified `dist/index.js`.
The staging dry run grew from 803,196 B to 934,079 B (302 KiB gzip) with the
shared XC, route, Wave and airspace readers. The SDK brings classic zod.
`pnpm --filter @av/tiles build` fails above 32,000 B minified `dist/index.js`;
[apps/tiles](../apps/tiles/src/index.ts) caps upstream tile bodies at 1 MiB,
concurrent cold-miss leases at 96 per isolate under per-request `IoContext`
execution (96 MiB worst-case buffer envelope, HTTP 503 `tile-busy` past the
cap), per-attempt upstream fetches at 8 s, and `TILE_RATE_LIMITER` at 2,400
requests per 60 s per client IPv4 or IPv6 `/64`.

## Runtime and load checks

- `pnpm test:integration apps/api`: verifies in local `workerd` that 8
  concurrent requests coalesce into one R2 read even if the first client
  disconnects.
- Diagnostic headers: `X-Av-R2-Reads`, `X-Av-R2-Bytes`, `X-Av-Cache-Hits`,
  `X-Av-Coalesced`, `X-Av-Response-Cache`, `Cf-Cache-Status`, `Age`, and
  `Server-Timing` (`admit`, `r2`, total wall time). Measure decode CPU locally
  because the Workers clock advances on I/O. Route estimates add
  `estimate-cache` and, on misses, `airspace`, `lattice` and `solve`.
  Airspace and lattice overlap. `series` marks use of the hourly copy.
  `seriesSelections` counts served frame-and-field groups, including
  reuse within the request.
- Flags: `AV_REQUEST_METRICS=true` logs structured route counters;
  `AV_RESPONSE_CACHE=off` disables Cache API reuse while keeping isolate caches.
- Load test profile: 5 min per cache mode at 10 req/s (90% tiles, 4% samples,
  6% metadata, max 20 concurrent, 3,000 requests), sampling
  `Runtime.getHeapUsage` every 100 ms.

### Local replay

Local `workerd`, 2026-12-21, Node 22.23.4 and Wrangler 4.156.0. One discovery
read per fresh Worker precedes the counts. Every response was 200. Zero
timeouts or 503s. Cache hits count the response cache and isolate separately.

| Run | Requests / s elapsed | Peak concurrent clients | R2 reads / bytes | Response hits / isolate hits |
| --- | ---: | ---: | ---: | ---: |
| Normal on | 3,000 / 299.91 | 1 | 48 / 151,710 | 2,988 / 8,992 |
| Normal off | 3,000 / 299.91 | 2 | 3,690 / 45,740,150 | 0 / 14,430 |
| Stall on | 23 / 3.87 | 20 | 45 / 594,597 | 10 / 103 |
| Stall off | 23 / 3.90 | 20 | 102 / 1,738,533 | 0 / 82 |

MiB during requests (sampled peak) / 10 s after drain. Sum uses simultaneous
heap, embedder and backing readings. The inspected process RSS includes
local storage, caches and inspector overhead. It can rise while idle.

| Run | JS used | Embedder | Backing | Sum | Process RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Normal on | 32.59 / 12.37 | 12.79 / 2.82 | 1.92 / 1.17 | 46.69 / 16.36 | 369.27 / 368.75 |
| Normal off | 32.56 / 7.23 | 12.30 / 0.35 | 3.85 / 0.98 | 46.64 / 8.55 | 398.36 / 399.08 |
| Stall on | 46.89 / 47.44 | 1.72 / 1.72 | 4.68 / 5.49 | 53.30 / 54.65 | 254.83 / 256.89 |
| Stall off | 47.32 / 6.98 | 1.35 / 0.26 | 6.29 / 1.41 | 54.96 / 8.65 | 259.64 / 278.00 |

Normal uses the 8×5 native, 15×9 fine fixture (2 h, 49 objects). Read
2,700 wind, fine, lift and overview tiles, 120 samples and 180 frame headers.
Stall extends it to 29×17 fine and 24 h (357 objects plus 25 series objects,
4,674,415 series bytes). At 09Z, eight fine series packs, four two-block
route packs and eight cold profile points paused 2.5 s after headers, then
cancelled. One full read of each succeeded afterwards (245,760, 134,444
and 36,051 B respectively). Local buffers may absorb these bodies before
cancellation. The test measures client recovery and reservation release.

Read / response reservations peaked at 2.05 / 7.59 MiB with caching and
2.43 / 4.40 MiB without, within 32 / 16 MiB. Both counters returned to zero.
Heap stayed high after the cached burst. Keep the existing budgets.

<details>
<summary>Reproduce locally</summary>

Run `pnpm dev --seed-only` and `node --import tsx scripts/seed-stalled.ts`
from the root. The latter adds reservation counters in an ignored API copy.
For each `mode` (`on`, `off`) and `fixture` (`fixture`, `stalled`) start a
fresh Worker, leaving the seed idle.

```sh
mode=on
fixture=fixture
entry=test/fixture-worker.ts
if [ "$fixture" = stalled ]; then entry=.wrangler/stalled/worker.ts; fi
state=$(mktemp -d)
cp -R ".wrangler/$fixture-state/v3" "$state"
(cd apps/api && node ../../node_modules/wrangler/bin/wrangler.js dev "$entry" \
  --local --ip 127.0.0.1 --port 8896 --inspector-port 9296 --persist-to "$state" \
  --var AV_LOCAL_DEVELOPMENT:true --var AV_RESPONSE_CACHE:$mode \
  --var AV_REQUEST_METRICS:false --log-level warn --show-interactive-dev-session=false)
```

In a second terminal run `node scripts/worker-memory.mjs 8896` from the
root, appending `stall` for the extended fixture. Stop Wrangler before the
next run. The [replay](../scripts/worker-memory.mjs) samples the inspector
at port + 400, polls RSS with `ps` once per second and leaves GC automatic.
The measured runs used separate port pairs for each mode.

</details>
