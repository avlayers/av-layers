# API memory under load

A replay of map, sample and metadata reads against a local Worker, to check the
[memory budget](../serving-budgets.md#memory). Heap, streams and responses stayed inside
their shares, with and without the response cache. Coverage of every model at once, as in
production, is open in [#401](https://github.com/avlayers/av-layers/issues/401).

The full profile is 5 min per cache mode at 10 requests a second (90% tiles, 4% samples,
6% metadata, at most 20 at once, 3,000 in all), with `Runtime.getHeapUsage` sampled every
100 ms.

## Results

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

In a second terminal run `node scripts/worker-memory.mjs 8896` from the root,
appending `stall` for the extended fixture. Stop Wrangler before the next run.
The replay samples the inspector at port + 400, polls RSS with `ps` once per
second and leaves GC automatic. The measured runs used separate port pairs for
each mode.

</details>
