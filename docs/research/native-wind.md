# Native wind on first open

Keep the current span order. On the [Colorado replay](https://github.com/avlayers/av-layers/issues/1261)
all seven cold wind spans started within 1 ms, using seven of twelve foreground
lanes. Moving the last two-tile span ahead of the singletons saved no queue wait.
The three largest spans were already first.

## Replay

On 2026-12-21 at `fa4f8559`, serve the [preview](../../apps/preview/README.md)
against the public forecast API. Open these settings in a fresh Chrome context.

```text
?model=rrfs&run=20261220T085713Z-7d67d370-9cfd-4575-ab70-13897d5a8d0b&t=2026-12-20T15:00:00.000Z&lat=39.75&lon=-105.25&z=8&ref=agl&wheight=surface&renderQuality=full&benchObserver
```

Chrome 159.0.8154.108, Metal on an Apple M4 Max, 390 × 844 CSS px at 1×,
1,408 particles. Apply CDP network emulation to the API origin only at 625,000 B/s
and 100 ms latency. Keep clouds and rain on. Alternate three pairs of cold opens.

- A uses [WindTransport.fetchChunks](../../packages/client/src/client-wind-transport.ts)
  unchanged. B locally sorts the already grouped uncached batches by descending
  `batch[0].bytes * batch.length` immediately before lane assignment. Apply once
  to the first foreground unpacked request containing wind on f009. Keep ties
  stable. The four fine spans were already in flight.
- Time the first [paint marks](../preview-performance.md#render-quality-and-trace-marks)
  for lift and wind. At the end of [refit](../../apps/preview/src/features/sites/sites-layer.ts),
  require native wind on the displayed build and hour, 12 visible launches
  with sectors, all 12 final with gusts and no pending checks or samples.
  Wait another 500 ms, then step right twice and left twice, repeating the checks.

## Results

Medians in ms from navigation for open, then from each keypress.

| Stage | Lift A / B | Wind A / B | Final fits A / B |
|---|---:|---:|---:|
| f009 cold | 1,073 / 863 | 2,376 / 2,186 | 2,673 / 2,498 |
| f010 | 312 / 290 | 1,502 / 1,446 | 1,870 / 1,837 |
| f011 | 28 / 50 | 1,263 / 1,308 | 1,611 / 1,670 |
| f009 warm return | 37 / 37 | 16 / 16 | 608 / 606 |

The apparent cold gain predates the sort. First wind requests started at
819, 577, 814 ms in A and 672, 527, 622 ms in B. From that first request to
native paint the medians were **1,562 / 1,564 ms**, to final fits **1,866 /
1,876 ms**. The last wind response finished in 1,496–1,497 / 1,497–1,505 ms.
Startup varied on the shared host. These figures compare order on this build.

First pair, CDP request start–finish in ms from navigation, by tile span.

| Span | Expected B | A | B |
|---|---:|---:|---:|
| 2483–2485 | 266,532 | 819–2,299 | 672–2,160 |
| 2572–2574 | 266,532 | 819–2,309 | 672–2,167 |
| 2661–2663 | 266,532 | 819–2,316 | 672–2,177 |
| 2750–2751 | 177,688 | 819–2,071 | 672–1,932 |
| 2752 | 88,844 | 819–1,771 | 673–1,634 |
| 2839 | 88,844 | 819–1,613 | 673–1,476 |
| 2840–2841 | 177,688 | 819–2,160 | 673–2,020 |

The seven wind requests transferred 727,752–727,835 B including headers.
At final fits 34–35 forecast responses had completed (980,341–986,907 B),
with 21 API requests in flight at peak. Returning warm to f009 needed zero
new f009 wind requests. Separately, `pnpm bytes --url <preview>` on its
1440 × 900 default viewport recorded 35 network requests and 309,706 wire
bytes to first paint, then 109 and 849,558 B to settle.

Every step matched A's surface speed and direction at all 200 points
(10 × 20 from 38.9° N, 105.73° W, steps 0.088° north and 0.105° east).
All 12 final fits, hazards and gust readings matched for each step. With B,
returning HTTP 400 for f009 wind or stepping away during stalled reads
produced no f009 wind paint or fit. All seven stalled spans aborted.
Both cases painted f010. Keep [#1261](https://github.com/avlayers/av-layers/issues/1261)
open for a measured improvement to native wind.
