# Serving budgets

What keeps the API inside its Worker, and what a client sees at the limit. Each limit is a
named constant beside what it bounds; this page has the sums and the rules. Raise one only
with a [measurement](#measure).

## Memory

One isolate plans for 110 MiB while it serves 20 requests:

| Part | MiB |
| --- | ---: |
| Caches that outlive a request | 32 |
| Storage reads and their checks | 32 |
| Responses on their way out | 16 |
| Parsed metadata | 8 |
| Runtime and headroom | 22 |

The caches allocate their 32 MiB share across `ISOLATE_CACHE_BUDGETS`. The coverage masks of
all configured models stay in memory and take about 15 MiB of their 19.375 MiB coverage budget,
leaving headroom for the next regional model. Route weather indexes have a budget of their own,
sized for one index per model plus a second GFS index (about 755 KB at 103 map frames) across a
run rollover.

The [replay](research/worker-memory.md) measured a small working set.

## At the limit

- **Full pool or queue, or a missed deadline:** 503, uncached. Clients retry.
- **Shared reads:** requests for the same object wait on one read, up to `maxWaiters` in each
  `MaterializedReads`. A waiter takes about 2.5 KB. A run missing from its pointer waits up to
  1 s for a fresh one, in places of its own.
- **Native wind tiles:** a direct request can read the index and range together once the
  frame establishes the bounds. A bad index can cost one extra range read. The range counts
  against the same 8 MiB share as optional cache fills while awaiting the index. With no room
  it waits for the index, as do frame packs and route estimates.
- **Rate limit per address:** 429, on every route for forecast data, also when the Worker's
  cache answers. Catalog, manifests and ridge tiles have none. The Worker settings hold the
  numbers.
- **Route estimates:** an isolate builds `MAX_ESTIMATES` at a time and answers more with 503.
  [`searchRadiusM`](../packages/xc/src/lattice.ts) sizes the forecast around the launch: 450 km for
  GFS, at most 3,395 cells up to 70° latitude, and 250 km for the other models, up to 14,235 in the
  north of ICON-EU. The airspace of a GFS window is 12–36 tiles up to 50° latitude and 0.2–5 MB
  decoded, most in the Alps, and up to 108 small tiles farther north. It comes from the storage
  read pool too.
  Their lattices hold at most half of that pool, and a solve gives its memory back
  before the next request runs. This keeps memory for other reads. `ESTIMATE_RATE_LIMITER`
  counts the new estimates of one Cloudflare location together and answers 429 past its limit.
  Cached estimates and every other route still answer. `MAX_SOLVE_STEPS` ends a long solve,
  because no timer fires during computation. `limits.cpu_ms` in the Worker settings backs it
  for every route.
- **Large answers:** JSON stops at 1 MiB. Profiles come in pages; `maxProfileFrames` gives
  their size. A launch map hour fits one such page. The writer skips the hourly copy
  above 1 GiB of working rows. With 14,627 sites and 103 GFS map frames even 640 bytes
  per site and frame take 920 MiB before excluding dense tiles and uncovered sites.
- **Suggested tasks** read the [compact XC inputs](operations.md#xc-file), then the
  [hourly copy](operations.md#series-copy) for the models in `AV_ROUTE_SERIES`, then
  frames. A missing copy or a full pool moves on to the next. A wrong checksum fails the
  request. Browsers and the CDN never store the answer, because its address leaves out the
  airspace release. See the [route forecast reuse study](research/route-forecast-reuse.md)
  for measured read, byte, memory and browser timings across all configured models.
- **MCP:** the [spend cap](../apps/mcp/README.md#spend-cap) counts its API requests.

## Bundles

`pnpm build` of each Worker ([`worker-build.ts`](../scripts/worker-build.ts)) fails above its cap in
[`budgets.ts`](../budgets.ts). The API's also fails when classic zod gets in: import contract
schemas from `@av/contracts/zod`.

## Browser

The layers of v1 lease memory from one `PreparationBudget`, halved on devices that report
4 GiB or less. The hour on screen has a part reserved, and gives way last. One scheduler
runs the requests and keeps lanes free for what the pilot looks at. v2 sets its limits in
`connectServer`.

Stored XC tiles stay within `XC_TILE_BYTES` (2 MiB): when a tile exceeds the cap,
`buildXcFile` re-projects it at 3/4 and then 1/2 its side length (128, 96, 64 for detail
tiles). An XC tile unpacks to at most `XC_TILE_RAW_BYTES`. The largest measured is 24.4 MiB,
ICON-EU with 120 daylight hours. Where a detail tile does not fit, the map stays on the
overview. Deploy the readers before the archive writes tiles above their limit.

## Measure

`pnpm test:integration apps/api` checks that 8 equal requests make one R2 read, even if the
first client leaves.

Every answer carries its cost:

| Header | Says |
| --- | --- |
| `X-Av-R2-Reads`, `X-Av-R2-Bytes` | Storage reads of this request |
| `X-Av-Cache-Hits`, `X-Av-Coalesced` | Reads saved by the isolate |
| `X-Av-Response-Cache`, `Cf-Cache-Status`, `Age` | Whether a cache answered |
| `Server-Timing` | Milliseconds for admission, R2 and the whole; for suggested tasks also each step and the copy they read |

The clock of a Worker advances only on I/O, so measure decoding locally.

Route estimates in Node 22 on an M-series Mac, 30 December 2026. `Live` solves 15 places in nine
models from production runs; `long day` puts strong lift and up to 24 daylight hours over the same
terrain:

| | Solves | Steps, most | CPU ms, p95 / most | Lattice + solver MB, most |
| --- | ---: | ---: | ---: | ---: |
| Live | 675 | 19,165 | 191 / 406 | 2.4 + 2.7 |
| Long day | 480 | 31,817 | 2,178 / 2,209 | 6.1 + 5.7 |

`AV_REQUEST_METRICS=true` logs the same counters per route. `AV_RESPONSE_CACHE=off` turns
off the response cache and keeps those of the isolate.
