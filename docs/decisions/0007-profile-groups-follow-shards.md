# 0007. Atmospheric profiles stay in the build shard's frame groups

**Status:** accepted, 2026-12-16

## Context

Each forecast shard writes its own native profile pack. `finalizeBuild` in
[parallel.ts](../../apps/batch/src/parallel.ts) publishes one profile group per
shard receipt. Scalars are repacked into 24-frame serving groups; profiles keep
the shard groups.

The [current GFS schedule](../reference.md#configured-models) extends hourly
maps to 72 h. The December 16 benchmark used 40 one-frame map groups and
8 four-frame tail groups, with 302 B records, 94.4 MB per frame and 6.80 GB
per build. Records are cell-major with a
group's frames contiguous, so grouping changes the number of R2 reads per
request and leaves the bytes read unchanged.

[#838](https://github.com/avlayers/av-layers/pull/838) replayed the reader
locally at 10 ms per R2 read ([local replay](#local-replay)).
Four-frame map groups cut 40-frame cold reads from 47 to 17 and TTFB from 134 to
89 ms.

## Decision

Keep the current layout and add no profile regrouping step.

The measurements behind this were taken in production on 2026-12-16 against GFS
build `20261216T043642Z`, cold, from Cloudflare IAD, using read-only `/profile`
GETs with all native layers. Quantiles are linear p50.

- **R2 reads are slow, but they run in parallel.**
  - One R2 read stage costs 250-450 ms.
  - The reader runs a request's reads in parallel within the
    [resource limits](../../apps/api/src/resources.ts), so read count barely
    affects latency until those limits queue.
  - A single 4-frame request took 454 ms in the Worker as four 1-frame groups and
    443 ms as one 4-frame group (n = 35).
- **Point view in the benchmark.**
  - The point panel opened on the 40-frame day horizon: 8 requests and 56 reads.
  - The selected hour shows at 457 ms and the view completes at 1,203 ms
    (n = 17).
  - The selected hour reads one profile group under any layout.
- **Grouping did not make loads faster in a live comparison.** GFS frames 40-71
  used 4-frame groups. Each round loaded frames 0-31 (1-frame groups) and
  frames 40-71 at the same fresh cell, with
  [client-point.ts](../../packages/client/src/client-point.ts) paging and
  alternating order (n = 26).
  - Reads fell from 44 to 12.
  - Completion did not change: paired median 12 ms, 13 of 26 rounds either way.
  - The first page landed 116 ms later: the client sees the fastest of 2 pages
    in place of the fastest of 6.
- **Publishing cost.**
  - Regrouping in finalize would move 3.78 GB more through stage, merge and
    upload. At the measured 33 s/GB (10.56 GB of scalars in 346 s), that adds about
    2 min to every GFS cycle.
  - ICON-EU (9.1 GB) and HRDPS (20.7 GB) would pay about 5 and 11 min.
  - Building 4 map hours per shard is roughly time-neutral because the 40-wide
    matrix ran in two waves. It couples per-hour failures and changes the
    scalar and wind outputs too.
- **Wider frame groups widen `/transect` reads.** They multiply the per-cell
  stride, which caused failures on fine models
  ([#905](https://github.com/avlayers/av-layers/issues/905), fixed in
  [#949](https://github.com/avlayers/av-layers/pull/949)).
- **R2 storage and operation costs are negligible either way.**

## Consequences

- The measured 72-frame GFS load made about 66 cold R2 reads. That is roughly
  $0.02 per 1,000 cold loads, well inside the free tier.
- Pilot latency work targets per-stage R2 latency and page cache keys. The rest
  pages drop the selected frame, so their keys depend on the selected hour.

## Revisit when

- Warm-manifest profile pages show `worker - admit - r2` above 100 ms in
  `Server-Timing`, or `binaryReads` queue timeouts (`503`), meaning isolate
  queueing.
- R2 per-read latency falls below about 50 ms.

If either happens, regroup in finalize, the way
[serving-groups.ts](../../apps/batch/src/serving-groups.ts) regroups scalars.
`mergeShardedSamplePacks` already merges profile records. `writeServingGroups`
uses the scalar [CELL_BYTES](../../packages/contracts/src/format.ts). The
hour-pack `objects` filter in `finalizeBuild` must also drop profile packs. Adopt only if all of these hold:

- Transects stay within the read budget.
- The measured finalize delta is 60 s or less.
- A paired staging comparison fills the visible day at least 15% sooner.

## Local replay

```sh
AV_PROFILE_BENCH=1 pnpm test apps/api/test/profile.test.ts -t 'replays cold' --disableConsoleIntercept
```

[Local Worker replay](../../apps/api/test/profile.test.ts) with 10 ms per physical
bucket read, cold / repeat p50 ms over 20 trials (Node 22.23.4, 2026-12-15):

| Request | Frames | Cold reads | Body B | TTFB | Transfer | Decode |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Selected hour | 1 | 7 | 6,444 | 76.1 / 0.33 | 0.03 / 0.03 | 0.12 / 0.08 |
| Windgram page | 6 | 12 | 33,916 | 79.4 / 0.29 | 0.02 / 0.03 | 0.34 / 0.28 |
| Map horizon | 40 | 47 | 236,769 | 133.8 / 0.36 | 0.08 / 0.06 | 2.02 / 1.99 |
| Health first | 62 | 54 | 366,365 | 148.6 / 0.37 | 0.10 / 0.07 | 2.93 / 2.95 |
| Health tail | 10 | 9 | 59,870 | 79.2 / 0.38 | 0.04 / 0.03 | 0.75 / 0.68 |

Grouping 1 / 2 / 4 map frames per profile object cut 40-frame cold reads from 47
to 27 / 17 (cold TTFB 134 / 102 / 89 ms; selected hour flat at 7 reads). Parallel
72-frame paging in [client-point.ts](../../packages/client/src/client-point.ts)
completed in 106 / 99 / 94 ms cold (5.3 / 4.5 / 3.3 ms warm).
