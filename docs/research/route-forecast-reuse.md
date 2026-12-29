# Route forecast reuse and time to first preview

Keep all four stored forecast layouts (`route-weather`, `series`, `map-data` frames, and `surfaces` sample/profile shards). Compact `route-weather/v2` cuts `/route-estimate` R2 reads by 31.6× vs `frames` (5 vs 158 cold reads on the Alps fixture) and cuts Worker R2 wait from 65 ms to 3 ms, leaving solver CPU (173 ms) as 90% of a local warm-isolate miss. The dominant measurable wait to first preview sits in the browser: opening Preview v1 during map warming queues initial `/route-estimate` at `priority: 'background'` behind map horizon prewarming, delaying dispatch by `3.2–4.2 s` on phone (`8.3 s` median / `12.4 s` p95 warm-cache suggestion wait despite `5 ms` Worker latency); after task selection, Web v2 blocks first detailed weather behind `weeks.day()` `/profile` and `/sample` fan-out (`1.2–3.9 s`, `89–96` concurrent page `/profile`+`/sample` calls initiated during pick) before starting `/route-pack`.

Promote initial Preview v1 `/route-estimate` requests to `priority: 'foreground'` and arm the client request timeout after scheduler admission as the first step. Follow with shared `/route-packs` online batching in both clients and non-blocking launch-first preview staging in Web v2.

Measured against `d2f93ae0d` (runtime-identical to rebased `origin/main` `3f018bd9a`) with [scripts/route-reuse-study.ts](../../scripts/route-reuse-study.ts) (`pnpm study:route-reuse --part all --samples 21 --browser-samples 5`) on Node 22.23.4, pnpm 10.34.9, Wrangler 4.156.0, and Playwright 1.64.0.

## Study design and environments

Fixed sample sizes and interleaved round-robin pairing run across three environments before summarizing median and nearest-rank p95 (`sorted[ceil(0.95 × n) - 1]`):

- **Part A (in-process Worker replay, `n = 21` paired)**: all 10 configured products in [models.json](../../packages/contracts/config/models.json) on pinned `35×21` grids (preserving native spacing, projection, and XC stride, 9 daylight hours, build `20261101T000000Z-00000000-0000-0000-0000-000000001625`), plus `gfs-global` (`32×18` wrapping longitude, 16×16/24 h global layout) and `rrfs-multitile` (`66×22`, stride 2 crossing 2 regional 32×32 tiles and 3 × 4 h windows). Every sample index `i` interleaves `route-weather`, `series`, and `frames` across fresh `cold-isolate` buckets, `warm-isolate` (`AV_RESPONSE_CACHE=off`), and `warm-cache` (`AV_RESPONSE_CACHE=on`, asserting `status === 200`, `X-Av-Response-Cache: hit`, and `r2Reads === 0` on every warm-cache sample).
- **Part B (local `workerd` HTTP replay, `Cold1 (n = 1)` + `n = 21` paired warm runs)**: real terrain and weather from [alps.ts](../../scripts/fixtures/alps.ts) (`ALPS_PRODUCT`, `25×25` native, `125×125` fine, 62 map frames, 16 pressure levels, started at `+48 h` Day +2 so `frames[8]` at `09:00` Vienna stays >24 h ahead of wall clock) at Rofan (`47.4412, 11.7583`), served by three isolated `wrangler dev --local` workers interleaved round-robin with local MVT airspace tiles ([alps-land.ts](../../scripts/fixtures/alps-land.ts)). Distinguishes HTTP TTFB from full response time and measures six downstream preview and map endpoints.
- **Part C (Playwright browser replay, `n = 5` paired)**: joined Preview v1 (`VITE_OFFLINE_FIXTURE=false`) and Web v2 (`/v2/`) served via Vite MPA preview against local `workerd` with `AV_RESPONSE_CACHE=off` (`cold-miss`) and `on` (`warm-cache`), using software 3D Chromium and CDP throttling (`desktop`: 50 Mbit/s, 30 ms RTT, CPU ÷1; `phone`: 5 Mbit/s, 100 ms RTT, CPU ÷4), plus desktop offline saved-preview checks for both apps. CDP request bucketing partitions traffic by `requestWillBeSent` start (`initiated` vs `carriedOver` across phase boundaries) and records `/route-estimate` dispatch delay, TTFB, full transfer time, and Worker `Server-Timing`.

### Limitations

- Local in-memory and SQLite R2 reads have sub-millisecond to few-millisecond RTT; production Cloudflare edge-to-R2 misses add real WAN latency per round trip.
- Parts A, B, and C ran on a single Apple Silicon host with concurrent system load and software WebGL; absolute timings include host scheduling jitter (visible on Part A `av-wrf` and `wrf-nz-alps-1p5km` warm-isolate medians), while read counts, transferred bytes, peak allocations, and reader selections remain deterministic.
- Part B `Cold1` is a single cold-isolate observation (`n = 1`) per reader; medians and p95s apply only to the `n = 21` paired warm-isolate and warm-cache runs.
- [alps-land.ts](../../scripts/fixtures/alps-land.ts) synthesizes `512×512` `deflateLevel: 1` PNG Terrarium tiles (~500–720 KiB each, transferring 6.4–10.0 MiB of DEM per phase, roughly 8–10× larger than production Mapterhorn WebP tiles). Under the 5 Mbit/s phone cap, DEM transfer dominates raw link time; request counts, weather payload bytes, scheduler queue wait after `av:route-suggest`, and Worker `Server-Timing` remain DEM-independent.
- Browser sample size `n = 5` sets nearest-rank p95 equal to the sample maximum. Neither local fixture runs nor the 21-miss single-edge deployment sample from `#1604` (1.434 s cold median, 18/21 below 2 s) establish fleet p95.

## Deterministic correctness gate

Every configured model and stress grid ran before timing under four flag sets: `frames` (`AV_ROUTE_WEATHER=off`, `AV_ROUTE_SERIES=off`), `series-prod` (`AV_ROUTE_SERIES=gfs,icon-eu`), `series-all` (all 10 model IDs), and `route-weather` (`AV_ROUTE_WEATHER=*`). [apps/api/src/index.ts](../../apps/api/src/index.ts) matches `AV_ROUTE_SERIES` by exact comma-separated model ID (`AV_ROUTE_WEATHER` also accepts `*`).

All 12 Part A cases and the Part B Alps `workerd` build returned byte-identical `RouteEstimateResponse` JSON across every reader, with `0` leaked bytes in `inFlightAllocationBytes()`.

| Case | Projection | XC stride | Routes | `frames` reader | `series-prod` reader | `series-all` reader | `route-weather` reader | Byte-identical |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| `gfs` | regular-latlon | 1 | 2 | `frames` | `series` | `series` | `route-weather` | pass |
| `icon-eu` | regular-latlon | 1 | 4 | `frames` | `series` | `series` | `route-weather` | pass |
| `icon-ch1` | regular-latlon | 5 | 4 | `frames` | `frames` | `series` | `route-weather` | pass |
| `icon-ch2` | regular-latlon | 3 | 4 | `frames` | `frames` | `series` | `route-weather` | pass |
| `icon` | regular-latlon | 1 | 3 | `frames` | `frames` | `series` | `route-weather` | pass |
| `rrfs` | lambert-conformal | 2 | 4 | `frames` | `frames` | `series` | `route-weather` | pass |
| `av-wrf` | lambert-conformal | 2 | 4 | `frames` | `frames` | `series` | `route-weather` | pass |
| `wrf-va-1km` | lambert-conformal | 6 | 4 | `frames` | `frames` | `series` | `route-weather` | pass |
| `wrf-nz-alps-1p5km` | lambert-conformal | 4 | 4 | `frames` | `frames` | `series` | `route-weather` | pass |
| `hrdps` | rotated-latlon | 2 | 4 | `frames` | `frames` | `series` | `route-weather` | pass |
| `gfs-global` | regular-latlon (wrap) | 1 | 1 | `frames` | `series` | `series` | `route-weather` | pass |
| `rrfs-multitile` | lambert-conformal | 2 | 4 | `frames` | `frames` | `series` | `route-weather` | pass |
| `alps` (`workerd`) | regular-latlon | 1 | 4 | `frames` | — | `series` | `route-weather` | pass |

### Missing copies, sparse edges, late prune, no-task, and failures

Degraded fallback, successful no-task responses, and failures/timeouts are reported separately from task-producing timings. Every degraded case matched the `frames` baseline byte-for-byte. All four failure and timeout cases ran with `AV_RESPONSE_CACHE=on` and a fresh `StudyMemoryCache`, asserting `!cache.hasKeyContaining('/route-estimate')` (`Estimate cached: no`; any cache puts recorded belong to build admission `latest.json` and `manifest.json`). Every case ended with `0` leaked allocation bytes.

| Category | Case | HTTP | Actual reader / reason | Parity | R2 reads | R2 B | Estimate cached |
| --- | --- | ---: | --- | --- | --- | --- | --- |
| Missing copy | `gfs` (`route-weather` absent) | 200 | `series` | exact | 29 | 906,484 | — |
| Missing copy | `icon-eu` (`route-weather` absent) | 200 | `series` | exact | 29 | 962,802 | — |
| Missing copy | `rrfs` (`route-weather` absent) | 200 | `frames` | exact | 91 | 731,213 | — |
| Sparse edge | `rrfs` `STATUS_OUTSIDE` border | 200 | `rw` / `series` / `frames` | exact | 5 / 28 / 90 | 67,733 / 962,188 / 731,213 | — |
| Sparse edge | `icon-eu` 2-frame late window | 200 | `rw=route-weather`, `ser=frames` | exact | 4 / 39 / 39 | 67,392 / 338,869 / 338,869 | — |
| Late prune | `icon-ch1` 2nd `rw` window null | 200 | `frames` (restarted) | exact | 93 | 733,371 | — |
| Late prune | `icon-eu` 2nd `rw` window null | 200 | `series` (restarted) | exact | 31 | 967,296 | — |
| Late prune | `icon-eu` 2nd `series` bin null | 200 | `series+frames` | exact | 38 | 1,125,362 | — |
| No-task | `icon-eu` post-sunset | 200 | `none` (`no-daylight`, 0 weather reads) | — | 2 | 64,405 | — |
| No-task | `icon-eu` blocking launch CTR | 200 | `route-weather` (`hazard`, 0 routes) | exact | 5 | 71,002 | — |
| No-task | `icon-eu` `STATUS_NO_LIFT` | 200 | `route-weather` (`no-lift`, 0 routes) | exact | 5 | 69,810 | — |
| Failure | `icon-eu` corrupt `rw` digest | 503 | `publication-invalid` | — | 4 | 68,038 | no |
| Failure | `icon-eu` missing airspace tile | 503 | `airspace-unavailable` | — | 3 | 64,428 | no |
| Failure | `icon-eu` client abort | 499 | aborted pre-read | — | 0 | 0 | no |
| Timeout | `icon-eu` deadline overrun | 503 | `resource-limit` | — | 5 | 71,002 | no |

## Part A: 10-model Worker replay (`n = 21` paired)

Every model shows monotonic read, byte, and `lattice` build-time reduction from `frames` to `series` to `route-weather`. Warm Cache API hits (`X-Av-Response-Cache: hit`) take `0.09–0.16 ms` median (`0.10–0.99 ms` p95) with `0` R2 reads across all 12 cases.

| Case | Reader | Cold med / p95 (ms) | Lattice / solve med (ms) | Cold R2 reads / B | Peak alloc B | Warm-iso med / p95 (ms) | Warm-iso reads / B | Warm-cache med / p95 (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `gfs` | `route-weather` | 37.9 / 45.4 | 8.6 / 22.5 | 5 / 66,490 | 153,057 | 31.7 / 35.8 | 2 / 3,080 | 0.16 / 0.55 |
| `gfs` | `series` | 43.1 / 47.2 | 12.4 / 22.8 | 28 / 906,484 | 884,265 | 31.5 / 38.8 | 10 / 823,296 | 0.15 / 0.60 |
| `gfs` | `frames` | 48.9 / 55.6 | 17.8 / 23.8 | 90 / 700,086 | 89,641 | 36.3 / 45.3 | 41 / 616,448 | 0.14 / 0.30 |
| `icon-eu` | `route-weather` | 64.9 / 98.6 | 7.2 / 51.1 | 5 / 71,002 | 281,113 | 55.7 / 73.8 | 2 / 6,574 | 0.12 / 0.28 |
| `icon-eu` | `series` | 68.4 / 120.4 | 12.1 / 49.6 | 28 / 962,802 | 1,000,417 | 60.2 / 78.9 | 10 / 878,592 | 0.13 / 0.32 |
| `icon-eu` | `frames` | 76.0 / 119.5 | 16.8 / 51.1 | 90 / 731,824 | 150,497 | 57.9 / 73.8 | 41 / 647,168 | 0.12 / 0.21 |
| `icon-ch1` | `route-weather` | 11.4 / 21.9 | 3.1 / 2.6 | 5 / 66,653 | 18,013 | 7.0 / 9.3 | 2 / 3,323 | 0.14 / 0.63 |
| `icon-ch1` | `series` | 14.6 / 19.1 | 7.2 / 2.5 | 28 / 961,706 | 873,117 | 8.4 / 14.6 | 10 / 878,592 | 0.13 / 0.82 |
| `icon-ch1` | `frames` | 18.2 / 22.7 | 10.1 / 2.6 | 90 / 730,727 | 23,197 | 10.5 / 14.1 | 41 / 647,168 | 0.12 / 0.63 |
| `icon-ch2` | `route-weather` | 24.4 / 36.5 | 3.4 / 15.4 | 5 / 66,710 | 42,780 | 16.3 / 22.1 | 2 / 3,573 | 0.09 / 0.28 |
| `icon-ch2` | `series` | 30.5 / 50.3 | 8.8 / 16.3 | 28 / 961,706 | 882,204 | 18.8 / 23.4 | 10 / 878,592 | 0.09 / 0.16 |
| `icon-ch2` | `frames` | 32.9 / 46.4 | 11.3 / 15.5 | 90 / 730,727 | 32,284 | 19.8 / 24.8 | 41 / 647,168 | 0.09 / 0.13 |
| `icon` | `route-weather` | 61.7 / 245.0 | 15.5 / 39.4 | 5 / 69,758 | 281,113 | 48.6 / 62.3 | 2 / 6,574 | 0.10 / 0.24 |
| `icon` | `series` | 67.8 / 154.7 | 14.7 / 43.1 | 28 / 961,555 | 1,000,417 | 47.9 / 72.1 | 10 / 878,592 | 0.10 / 0.35 |
| `icon` | `frames` | 76.7 / 271.3 | 23.0 / 40.6 | 90 / 730,580 | 150,497 | 53.1 / 60.2 | 41 / 647,168 | 0.10 / 0.32 |
| `rrfs` | `route-weather` | 37.5 / 49.2 | 3.4 / 30.8 | 5 / 67,669 | 100,122 | 32.2 / 39.8 | 2 / 4,086 | 0.09 / 0.25 |
| `rrfs` | `series` | 42.3 / 50.0 | 7.0 / 29.6 | 28 / 962,188 | 903,066 | 34.9 / 42.7 | 10 / 878,592 | 0.09 / 0.49 |
| `rrfs` | `frames` | 41.2 / 49.0 | 8.4 / 29.4 | 90 / 731,213 | 53,146 | 36.4 / 42.3 | 41 / 647,168 | 0.09 / 0.32 |
| `av-wrf` | `route-weather` | 53.0 / 206.2 | 4.9 / 45.0 | 5 / 67,094 | 100,122 | 66.4 / 130.3 | 2 / 4,086 | 0.09 / 0.15 |
| `av-wrf` | `series` | 59.9 / 129.4 | 10.8 / 42.4 | 28 / 961,615 | 903,066 | 62.8 / 104.8 | 10 / 878,592 | 0.09 / 0.11 |
| `av-wrf` | `frames` | 61.3 / 144.2 | 16.7 / 41.7 | 90 / 730,638 | 53,146 | 69.4 / 154.8 | 41 / 647,168 | 0.09 / 0.14 |
| `wrf-va-1km` | `route-weather` | 8.9 / 9.7 | 2.2 / 2.0 | 5 / 66,553 | 12,432 | 4.8 / 6.7 | 2 / 3,275 | 0.09 / 0.13 |
| `wrf-va-1km` | `series` | 12.5 / 16.8 | 6.4 / 2.1 | 28 / 906,343 | 815,760 | 7.0 / 7.8 | 10 / 823,296 | 0.09 / 0.10 |
| `wrf-va-1km` | `frames` | 14.4 / 35.2 | 8.4 / 2.1 | 90 / 699,810 | 21,136 | 7.9 / 9.8 | 41 / 616,448 | 0.09 / 0.10 |
| `wrf-nz-alps-1p5km` | `route-weather` | 17.7 / 28.4 | 3.4 / 10.0 | 5 / 66,807 | 27,630 | 18.5 / 23.8 | 2 / 3,401 | 0.11 / 0.52 |
| `wrf-nz-alps-1p5km` | `series` | 25.3 / 31.5 | 10.5 / 9.7 | 28 / 961,811 | 876,654 | 20.1 / 25.3 | 10 / 878,592 | 0.11 / 0.36 |
| `wrf-nz-alps-1p5km` | `frames` | 29.2 / 37.3 | 13.7 / 9.7 | 90 / 730,823 | 26,734 | 23.3 / 27.5 | 41 / 647,168 | 0.11 / 0.28 |
| `hrdps` | `route-weather` | 63.1 / 85.5 | 8.8 / 46.8 | 5 / 66,027 | 100,122 | 52.4 / 67.2 | 2 / 4,086 | 0.11 / 0.68 |
| `hrdps` | `series` | 66.1 / 76.0 | 13.3 / 44.8 | 28 / 960,547 | 903,066 | 53.8 / 64.6 | 10 / 878,592 | 0.11 / 0.56 |
| `hrdps` | `frames` | 72.9 / 84.4 | 19.1 / 45.3 | 90 / 729,571 | 53,146 | 58.8 / 64.7 | 41 / 647,168 | 0.11 / 0.63 |
| `gfs-global` | `route-weather` | 22.1 / 35.7 | 5.8 / 8.6 | 5 / 66,176 | 31,527 | 13.1 / 25.3 | 2 / 2,788 | 0.12 / 0.99 |
| `gfs-global` | `series` | 27.0 / 35.8 | 11.5 / 8.0 | 28 / 905,140 | 826,335 | 15.2 / 18.3 | 10 / 823,296 | 0.13 / 0.45 |
| `gfs-global` | `frames` | 40.6 / 49.8 | 22.9 / 10.0 | 90 / 698,894 | 31,711 | 19.3 / 25.5 | 41 / 616,448 | 0.12 / 0.39 |
| `rrfs-multitile` | `route-weather` | 52.6 / 70.9 | 10.4 / 36.9 | 5 / 71,233 | 183,117 | 34.6 / 48.7 | 2 / 7,435 | 0.11 / 0.56 |
| `rrfs-multitile` | `series` | 57.7 / 70.9 | 14.8 / 37.0 | 28 / 1,347,476 | 1,301,901 | 38.5 / 53.2 | 10 / 1,259,520 | 0.12 / 0.27 |
| `rrfs-multitile` | `frames` | 60.3 / 70.6 | 18.5 / 36.4 | 90 / 1,110,431 | 83,341 | 40.3 / 55.0 | 41 / 1,017,856 | 0.11 / 0.22 |

Key Part A observations (binary `KiB = B / 1,024`):

- `route-weather` cuts cold R2 reads by **94%** vs `frames` (5 vs 90) and **82%** vs `series` (5 vs 28), and cuts warm-isolate R2 bytes by **99.3–99.7%** vs `series` (`2.7–7.3 KiB` vs `804.0–1,230.0 KiB`).
- `series` transfers **more R2 bytes than `frames`** (`883.9–1,315.9 KiB` vs `682.5–1,084.4 KiB`) and holds **3.6–65.6× higher peak allocation** (`796.6–1,271.4 KiB` vs `12.1–274.5 KiB` for `route-weather`) because it retains full 12-hour chunk windows in the 8 MiB optional pool for a 9-hour daylight selection.
- Responses are small (`924–2,808 B` raw, `527–807 B` gzip), making serialization and body transfer negligible compared to `lattice` and `solve`.

## Part B: Local `workerd` HTTP replay (Alps, `Cold1 (n = 1)` + `n = 21` paired)

On the real-terrain 62-frame Alps fixture at Rofan (`2026-12-31T08:00:00Z`, 4 suggested routes, `2,652 B` = `2.6 KiB` response), HTTP TTFB and full response time stay within `0.6–3.7 ms` of each other.

### `/route-estimate` by reader

`Cold1 (n = 1)` records the single first cold-isolate request per reader; `Warm-iso` and `Warm-cache` report median and nearest-rank p95 across `n = 21` paired samples.

| Reader | Cold1 (`n=1`) TTFB / Full (ms) | Cold1 (`n=1`) R2 reads / B | Warm-iso TTFB med / p95 (ms) | Warm-iso Full med / p95 (ms) | `r2` / `lattice` / `solve` med (ms) | Warm-iso reads / B | Warm-cache TTFB / Full med (ms) | Warm-cache Full p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `route-weather` | 274.5 / 275.4 | 5 / 201,675 | 190.8 / 227.2 | 191.4 / 227.8 | 3.0 / 11.0 / 173.0 | 2 / 125,015 | 6.1 / 6.8 | 9.5 |
| `series` | 317.5 / 318.7 | 51 / 2,759,750 | 237.2 / 300.7 | 238.8 / 302.4 | 27.0 / 40.0 / 180.0 | 21 / 2,617,344 | 6.0 / 6.5 | 9.3 |
| `frames` | 359.3 / 363.0 | 158 / 1,394,594 | 250.2 / 314.3 | 251.4 / 326.2 | 65.0 / 67.0 / 174.0 | 73 / 1,265,664 | 5.7 / 6.4 | 8.7 |

Against the subsecond cold median (`< 1,000 ms`) and `< 2,000 ms` p95 goals: local `workerd` `route-weather` lands at `275.4 ms` `Cold1 (n = 1)` and `191.4 ms` median / `227.8 ms` p95 warm-isolate (`6.8 ms` median / `9.5 ms` p95 warm Cache API). Because local `workerd` omits production edge-to-R2 network RTT and covers one `25×25` fixture domain, these numbers establish a local lower bound and isolate the `r2`/`lattice`/`solve` split; fleet p95 requires live edge observation across full grids. Once `route-weather` cuts R2 wait from `65.0 ms` (`frames`) and `27.0 ms` (`series`) to `3.0 ms` and lattice build from `67.0 ms` to `11.0 ms`, **`solve` (`173.0 ms`) accounts for 90% of warm-isolate Worker time**.

### Downstream preview and map endpoints (`workerd`, `n = 21`)

| Endpoint | Miss TTFB med / p95 (ms) | Miss Full med / p95 (ms) | Miss R2 reads / B | Hit TTFB / Full med (ms) | Body B |
| --- | ---: | ---: | ---: | ---: | ---: |
| `route-pack` (1 block, v2) | 16.9 / 20.7 | 17.6 / 21.1 | 9 / 213,789 | 5.4 / 5.9 | 28,802 |
| `route-packs` (3 blocks batched, v2) | 41.2 / 50.5 | 42.5 / 52.4 | 26 / 963,662 | 8.3 / 9.2 | 86,728 |
| `profile` (1 stop, 8 frames) | 9.2 / 12.9 | 10.1 / 13.7 | 3 / 1,420 | 7.0 / 7.6 | 46,914 |
| `sample` (1 stop, 8 frames, 3 layers) | 10.4 / 11.7 | 10.8 / 12.7 | 10 / 16,499 | 4.8 / 5.3 | 6,295 |
| `data/:frame/pack` (map frame pack) | 7.1 / 10.5 | 7.5 / 10.8 | 3 / 23,552 | 5.0 / 5.4 | 23,552 |
| `series/pack` (map + offline) | 8.4 / 9.7 | 9.0 / 10.9 | 3 / 282,624 | 6.2 / 7.0 | 282,624 |

Batching 3 blocks through `/route-packs` saves 19% of cold-miss latency (`42.5 ms` vs `3 × 17.6 = 52.8 ms`) and 48% of warm-cache latency (`9.2 ms` vs `3 × 5.9 = 17.7 ms`) while populating and reusing the exact `/route-pack` Worker Cache API entries.

## Part C: Caller trace and browser milestones (`n = 5` paired)

### Execution traces

**Preview v1** ([route-planner.tsx](../../apps/preview/src/features/route/route-planner.tsx), [services.ts](../../apps/preview/src/app/services.ts), [display-ops.ts](../../apps/preview/src/app/display-ops.ts), [client-request-scheduler.ts](../../packages/client/src/client-request-scheduler.ts), [client-xc-bytes.ts](../../packages/client/src/client-xc-bytes.ts), [forecast.ts](../../packages/client/src/route/forecast.ts), [route-winds.ts](../../apps/preview/src/features/route/route-winds.ts)):

1. Clicking `#route-button` creates a temporary 2-point seed line (`13.6 km` at the Alps `z=10.6` default view), immediately starting foreground `/route-pack?version=2` (`2–3` blocks) and Terrarium DEM fetches while lazy-importing `route-suggestions.tsx`.
2. Opening the planner leaves `explicit = false`, so `stopSuggest` (`route-planner.tsx:808, 843–845`) emits `mark('suggest')` and calls `xc.fetchRouteEstimate` at **`priority: 'background'`**. `armDeadline` (`client-xc-bytes.ts:41`) arms `DEFAULT_REQUEST_TIMEOUT_MS = 15_000` (15 s; `format.ts:22`, with `ESTIMATE_DEADLINE_MS = 12_000` retry cutoff at `format.ts:25`) before scheduler admission. Preview v1 configures `forecastScheduler` (`services.ts:20–35`) with `maxActive = 24`, `maxBackgroundActive = 20`, `maxInFlightBytes = 24 MiB`, and `maxBackgroundBytes = 20 MiB`. In `admits()` (`client-request-scheduler.ts:133`), background tasks block while `foregroundPending` is held `true` by `syncSelectedAdmission()` (`display-ops.ts:140–142`, while `rasterPending || windPending`), then queue FIFO behind background map horizon prewarming under the 20-slot / 20 MiB background cap with `request.priority = 'low'` (`client-request-scheduler.ts:238`). Under heavier load, lazy chunk import delay before `mark('suggest')` plus scheduler wait past the 15 s deadline aborts the request (`av:route-failed`).
3. Picking a suggested pill (`applySuggested`) draws the route line immediately (`8–28 ms`) and loads only `/route-pack?version=2` (`4–5` additional single-block HTTP calls, `220–274 KiB`, `7` total across open and pick) plus DEM tiles to complete `av:route-profile`. Multi-height wind barbs load afterward via `RouteWinds`, sharing the map's `WindDataCache` `overview-*` chunks. Hour chips and sensitivity previews reuse loaded route-pack blocks.
4. Offline fixtures and `pinned.fromDevice` builds disable suggestions (`suggestOrigin` in `route-planner.tsx:307–309`), keeping offline routes on already saved packs.

**Web v2** ([routes.ts](../../packages/feed/src/live/xc/routes.ts), [XcFinder.tsx](../../apps/web/src/route/XcFinder.tsx), [along/index.ts](../../packages/feed/src/live/along/index.ts), [along/packs.ts](../../packages/feed/src/live/along/packs.ts)):

1. Clicking `[data-act="route"]` then `[data-act="route-page:xc"]` lazy-loads `XcFinder`, which resolves origin altitude via `xcOrigin()` (`XcFinder.tsx:56–66`, blocking `/route-estimate` on `feed().relief()` DEM tiles when the map center is away from a named launch) while viewport launch pins concurrently load `/profile` and `/sample`.
2. `createXcRoutes` calls `fetchEstimate` at **`priority: 'foreground'`** (`routes.ts:65, 110`), keeping `/route-estimate` ahead of background map prewarming.
3. Picking a task (`applyTask` in `XcFinder.tsx:98, 130`) draws `[data-id="turn-1"]` and calls `showLine()`, then mounts `<Picture>`, which calls `feed().along()`. `createAlong` (`along/index.ts:54, 72–84`) spaces up to `MAX_STOPS = 10` stops (`stopsOn`), requests local hours in 8-frame pages via `weeks.day()` (a blocking ceiling of `<= 30 /profile + 30 /sample = 60` calls across 10 stops, throttled `AT_ONCE = 4`), and **returns `LOADING` (blocking `.route-side svg`) until all stops' day frames settle** (`along/index.ts:77`).
4. Once `weeks.day()` settles, `createAlong` immediately starts 7-day `weeks.week()` (`along/index.ts:78`) alongside single-block `/route-pack?version=2` (`along/index.ts:84`, `AT_ONCE = 4`). Together with viewport launch-pin refreshes triggered by `showLine()`, total concurrent page traffic initiated during `Pick → preview` reaches `49–52 /profile` and `40–44 /sample` calls plus `6 /route-pack` blocks (`0` carried over from before pick), followed by `22–30 /profile` and `10–16 /sample` calls during the 2 s post-preview settle window.

### Measured browser milestones (Worker separated from browser)

`Sent delay` is time from action click to `/route-estimate` `PerformanceResourceTiming.startTime` (`>= tAction`; for Preview v1, `mark('suggest')` occurs at `742–789 ms` desktop and `2,378–2,625 ms` phone, so the difference `Sent delay − mark` is pure client scheduler queue wait). `Est. TTFB / Full / Worker` separates CDP network TTFB, CDP full response time, and `Server-Timing: worker`.

| App | Device | API cache | `ok` / `n` | Est. sent delay med (ms) | Est. TTFB / Full / Worker med (ms) | Action → options med / p95 (ms) | Pick → line med (ms) | Pick → first weather med (ms) | Pick → profile med / p95 (ms) | Total → preview med / p95 (ms) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `preview-v1` | desktop | cold-miss | 5/5 | 1,510 | 343 / 344 / 296 | 2,233 / 4,018 | 8 | 944 | 3,160 / 3,240 | 5,472 / 7,178 |
| `web-v2` | desktop | cold-miss | 5/5 | 1,123 | 274 / 275 / 266 | 1,839 / 4,086 | 806 | 1,328 | 1,328 / 1,686 | 3,167 / 5,772 |
| `preview-v1` | phone | cold-miss | 5/5 | 5,870 | 316 / 354 / 286 | 7,585 / 8,021 | 28 | 1,458 | 2,616 / 2,917 | 10,200 / 10,937 |
| `web-v2` | phone | cold-miss | 5/5 | 6,534 | 300 / 317 / 278 | 7,387 / 8,336 | 1,403 | 3,381 | 3,381 / 4,088 | 11,429 / 11,593 |
| `preview-v1` | desktop | warm-cache | 5/5 | 1,120 | 40 / 75 / 2 | 1,468 / 3,652 | 8 | 590 | 1,641 / 2,847 | 3,391 / 6,498 |
| `web-v2` | desktop | warm-cache | 5/5 | 786 | 7 / 37 / 1 | 878 / 1,218 | 611 | 1,191 | 1,191 / 1,279 | 2,011 / 2,497 |
| `preview-v1` | phone | warm-cache | 5/5 | 6,597 | 25 / 131 / 5 | 8,339 / 12,445 | 27 | 1,464 | 2,714 / 3,498 | 10,991 / 15,943 |
| `web-v2` | phone | warm-cache | 5/5 | 7,071 | 28 / 265 / 3 | 7,562 / 8,273 | 1,431 | 3,917 | 3,917 / 4,442 | 11,571 / 12,366 |

Key Part C observations:

- Even on a `2–5 ms` warm API cache hit (`25–40 ms` TTFB), Preview v1 waits **`331 ms` (desktop)** and **`4,220 ms` (phone)** in `ClientRequestScheduler` AFTER `av:route-suggest` fires (`6,597 ms` total sent delay, `8,339 ms` median / `12,445 ms` p95 options wait — within `2.6 s` of the `15,000 ms` `DEFAULT_REQUEST_TIMEOUT_MS` deadline).
- On Web v2 phone, `xcOrigin()` relief lookup contends with `7.0–8.6 MiB` of synthetic PNG DEM tiles and `26` launch-pin `/profile`+`/sample` calls on the 5 Mbit/s link (`6,534–7,071 ms` sent delay); after task selection, `Pick → preview` still takes `3,381–3,917 ms` (`4,088–4,442 ms` p95) on phone and `1,191–1,328 ms` on desktop.

### Browser request fan-out (`startS`-bucketed, representative median visit)

Requests are bucketed strictly by `requestWillBeSent` start phase (`initiated` during the phase vs `carriedOver` started earlier and finishing during the phase).

| App & mode | Suggest phase initiated (carried-over) | Pick → preview initiated (carried-over) | Post-preview 1.5–2 s initiated |
| --- | --- | --- | --- |
| `preview-v1` desktop warm | 1 `route-estimate` (1.6 KiB), 3 `route-pack` (162.5 KiB, seed line), 15 `map-data`, 5 `series`, 2 `dem` (1.51 MiB) — carried: 2 `map-data`, 2 `sample` | 4 `route-pack` (220.3 KiB), 7 `map-data`, 1 `sample`, 14 `dem` (9.09 MiB) — carried: 3 `map-data`, 1 `basemap` | 23 `map-data`, 2 `sample`, 2 `series` |
| `web-v2` desktop warm | 1 `route-estimate` (1.6 KiB), 6 `map-data` — carried: 14 `profile`, 6 `sample`, 6 `dem` (3.59 MiB) | **49 `profile` (208.9 KiB) + 41 `sample` (106.6 KiB) = 90 calls**, 6 `route-pack` (326.8 KiB), 7 `map-data`, 13 `dem` (6.50 MiB) — carried: 0 weather/DEM | 22 `profile` (61.7 KiB), 10 `sample` (26.7 KiB), 7 `map-data` |
| `preview-v1` phone warm | 1 `route-estimate` (1.6 KiB), 2 `route-pack` (109.0 KiB, seed line), 10 `map-data`, 3 `sample`, 8 `dem` (3.63 MiB) — carried: 6 `dem` (4.46 MiB) | 5 `route-pack` (273.8 KiB), 6 `map-data`, 1 `sample`, 2 `dem` (1.45 MiB) — carried: 2 `map-data` | 11 `map-data`, 2 `sample`, 2 `series` |
| `web-v2` phone warm | 1 `route-estimate` (1.6 KiB), 14 `profile` (63.6 KiB), 12 `sample` (31.4 KiB), 9 `map-data`, 11 `dem` (6.72 MiB) — carried: 2 `map-data` | **52 `profile` (217.2 KiB) + 43 `sample` (105.7 KiB) = 95 calls**, 6 `route-pack` (326.8 KiB), 8 `map-data`, 16 `dem` (6.09 MiB) — carried: 0 weather/DEM | 30 `profile` (58.9 KiB), 16 `sample` (42.6 KiB), 7 `map-data` |

Offline saved-preview checks (desktop, `warm-cache` primed then `context.setOffline(true)`):

- **Preview v1**: saved URL kept `route=`, profile stayed rendered offline (`stillShowsProfileOffline = true`), `.route-suggest-bar` hid cleanly (`suggestBarHiddenOffline = true`), `0` offline `/route-estimate` requests.
- **Web v2**: reopening a saved route from the Saved tab rendered `.route-side svg` in `318.1 ms` offline; switching wing polar (`pg-comp`) on the XC tab showed `"No signal"` (`xcTabShowsNoSignal = true`) with `0` offline `/route-estimate` requests.

## Caller information matrix and substitution blockers

Each caller's minimum data requirements determine which layouts can substitute without losing forecast accuracy or hazard completeness. Lossy substitutes were excluded from timing.

| Caller | Required fields | Precision & quantization | Masks & categories | Vertical levels | Time & spatial coverage | Exact substitution blockers |
| --- | --- | --- | --- | --- | --- | --- |
| `/route-estimate` ([xc-estimate.ts](../../apps/api/src/xc-estimate.ts), [route-inputs.ts](../../packages/xc/src/route-inputs.ts)) | `usable-lift-msl/agl`, `maxGround`, `thermal-velocity`, `surface-lcl-msl`, `star-rating`, `precip-rate`, `wind-gust-10m`, `cape-jkg`, 500 m AGL & lift-top wind `u/v` | `u16` lift (`encodeLift`), `f32`/`f64` terrain/means, `i16/100` wind, `u16` field codes | 2-bit status, `MISSING`, `EDGE`, pooled native & interior hazard flags (`haz15`, `storm`, `tier`, `noLift`) | 2 wind modes (`500 m AGL`, `lift-top`) | Daylight frames + 1 trailing hour; 250 km radius on >= 6 km target XC grid (native stride 1 on >= 6 km models like GFS, ICON, and ICON-EU; pooled stride 2..6 on finer grids) | Served losslessly by `route-weather` (40 B / 80 B), `series`, or `frames`. `route-weather` drops per-cell fine lift and all non-XC fields. |
| Preview v1 route preview ([route-pack.ts](../../packages/contracts/src/route-pack.ts), [route-winds.ts](../../apps/preview/src/features/route/route-winds.ts)) | 15 `ROUTE_LAYERS` (`usable-lift-msl/agl`, `thermal-velocity`, `thermal-top-msl`, `surface-lcl-msl`, `bl-mean-wind-u/v`, `star-rating`, `star-rating-reason`, `storm-level`, `sfc-temp-c`, `sfc-dewpoint-c`, `cloud-cover-total/low`, `precip-rate`) + overview wind barbs | `i16` scaled per layer (`ROUTE_PACK_NULL = -32768`), `u8` status + support flags | Fine-cell status + `SUPPORT_OVERDEVELOPED` / `SUPPORT_CLOUD_CAPPED`; v2 native donors for `star-rating`, `star-rating-reason`, `storm-level` | BL mean wind + overview wind ladder (`WIND_MSL_HEIGHTS` / `WIND_HEIGHTS`) via `RouteWinds` | Full local day (03:00–03:00, <=24 frames within `renderedFrames(manifest)`); 16×16 fine blocks along route | **`route-weather` blocked**: omits fine 1–3 km lift cells, `thermal-top-msl`, `bl-mean-wind`, `star-rating-reason`, `storm-level` native donor, temp, dewpoint, and clouds. (`route-weather` carries the same `renderedFrames(manifest)` horizon as `route-pack`.) |
| Web v2 route preview ([along/index.ts](../../packages/feed/src/live/along/index.ts), [air.ts](../../packages/feed/src/live/air.ts)) | Full `Hour` at <=10 stops: all 15 `ROUTE_LAYERS` + `wind-10m-u/v`, `wind-gust-10m`, `cape-jkg`, `cloud-cover-mid/high`, `visibility`, `surfacePressureHpa`, `profile.derived`, vertical `levels`, plus `/route-pack` surface cells between stops | `f32` JSON via `/profile` & `/sample`; `i16` scaled via `/route-pack` v2 | Per-layer `status` + `support`, `profile.status`, v2 native categorical donors in `packs.ts` | All model/isobaric levels (`heightM`, `pressureHpa`, `temp`, `dew`, `u`, `v`, `omega`) | Hours `05..22` on active day (`weeks.day`), then 7 days (`weeks.week`); <=10 stops + fine route-pack blocks | **`route-weather` blocked** (same field omissions as Preview plus vertical levels, and omits outlook frames beyond `mapFrameCount`, such as hours `75–168` on GFS and `75–120` on ICON-CH2 needed by 7-day `weeks.week()`). **`/route-pack` alone blocked** for full `Hour`: omits vertical `levels`, `profile.derived` (`effectiveCloudLimitM`, `mixedLayerLclM`, `cuPotentialM`, `buoyancyShearRatio`), `wind-10m`, `wind-gust-10m`, `cape-jkg`, `cloud-cover-mid/high`, and `visibility`. |
| Map view ([wind-data.ts](../../apps/api/src/wind-data.ts), [wind-series.ts](../../apps/api/src/wind-series.ts)) | `lift-*` overviews, `overview-*` wind modes, `field-*` tiles, `fine` lift/terrain, native `wind` tiles | Byte-planed `u16` / `i16` + status planes | Per-cell 2-bit status + support bits | Native 3D wind levels + overview wind modes | Selected frame or multi-hour horizon windows; viewport tiles | **`route-weather` blocked** (coarse >= 6 km pooled cells). **`series` partial**: covers lift/overview/field multi-hour tiles; native 3D wind stays in `map-data` frames. |
| Offline pack ([pack-xc.ts](../../apps/preview/src/features/packs/pack-xc.ts), [route-pack.ts](../../apps/api/src/route-pack.ts)) | `series/pack` tiles, `route-packs` v2 blocks, launch file, airspace z7 tiles, optional `AXC1` reach tiles | Same as map `series` + `route-pack` v2 | Preserves v2 native categorical donors + airspace tile list | Overview wind ladder + BL mean wind | Multi-day map horizon + local route days; user-selected bounding box | Shares `series/v1` with map warming and `/route-packs` Cache API entries with online `/route-pack`. |

## Matched map, route preview, and offline R2 key overlap

Measured on the pinned `icon-eu` fixture (`35×21` native, `70×42` fine, 9 hours, profiles attached) for the same area, build, and hour:

| Workload | HTTP calls | R2 reads | R2 B | Distinct payload keys | Wire B (gzip) | Wall (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `estimate:route-weather` | 1 | 5 | 71,002 | 2 | 2,664 (774) | 87.6 |
| `estimate:series` | 1 | 28 | 962,802 | 25 | 2,664 (774) | 91.4 |
| `estimate:frames` | 1 | 90 | 731,824 | 88 | 2,664 (774) | 84.3 |
| `preview:route-pack-single` (4 blocks) | 4 | 35 | 1,786,225 | 10 | 361,554 (3,487) | 190.4 |
| `offline:route-packs-batch` (4 blocks) | 1 | 35 | 1,786,225 | 10 | 361,570 (3,229) | 122.3 |
| `v2-along:4stops+packs` | 20 | 103 | 1,843,533 | 17 | 554,820 (24,483) | 220.7 |
| `map:frame-pack` | 1 | 10 | 91,980 | 8 | 23,552 (134) | 13.0 |
| `map+offline:series-pack` | 1 | 9 | 280,026 | 7 | 211,968 (912) | 12.2 |

Genuinely shared R2 payload keys (excluding admission `latest.json` and `manifest.json`):

- **`estimate:route-weather`**: shares **0 payload keys** with map, route preview, or offline workloads (`route-weather/v2/.../index.bin` and `0.bin` are dedicated).
- **`estimate:series` ∩ `map+offline:series-pack`**: **7/7** series payload keys shared (`series/v1/.../index.json`, `lift-2`, `overview-*`, `field-*`).
- **`estimate:frames` ∩ `map:frame-pack`**: **8/8** frame payload keys shared (`map-data.json`, frame descriptor, `lift-2`, `overview-*`, `field-*`).
- **`preview:route-pack-single` ∩ `offline:route-packs-batch`**: **10/10** identical payload keys (`coverage/...` and `surfaces/.../samples/`), identical 35 R2 reads and `1,786,225 B` (`1.70 MiB`) R2 bytes, in **1 HTTP call vs 4** (36% faster in-process: `122.3 ms` vs `190.4 ms`).
- **`v2-along:4stops+packs` ∩ `preview:route-pack-single`**: **10/10** shared surface/coverage payload keys, plus 7 extra keys (`surfaces/native/profiles/` and `map-data.json` for fine terrain), costing `20` HTTP calls and `103` R2 reads vs `4` HTTP calls and `35` R2 reads.
- Browser-side sharing verified in source: `WindDataCache` `overview-*` chunks are shared between the map and Preview `RouteWinds`; `/airspace/<tag>/` tiles are shared across map and both planners; Cache Storage `/route-pack` entries are shared across Preview departure chips, sensitivity previews, and offline route packs.

## Build time, stored bytes, and recurring cost

### Measured fixture storage and copy build time

On the realistic non-uniform terrain/weather Alps build (`25×25` native, `125×125` fine, 62 map frames; binary `KiB = B / 1,024`, `MiB = B / 1,048,576`):

| Layout | Objects | Stored bytes | Copy build time (local) | Share vs `map-data` |
| --- | ---: | ---: | ---: | ---: |
| `map-data` (frames) | 2,172 | 43,802,176 B (41.77 MiB) | base build | 100.0% |
| `surfaces` (samples + profiles) | 9 | 43,159,552 B (41.16 MiB) | base build | 98.5% |
| `series` (`series/v1`) | 203 | 28,853,924 B (27.52 MiB) | 299 ms | 65.9% |
| `route-weather` (`route-weather/v2`) | 2 | 593,585 B (579.7 KiB) | 309 ms | **1.4%** |

Alps `route-weather/v2` is **48.6× smaller** than `series` (`579.7 KiB` vs `27.52 MiB`), split into `590,543 B` (`576.7 KiB`) in `0.bin` plus `3,042 B` (`3.0 KiB`) in `index.bin`. Measuring the part gzip ratio strictly from `0.bin` (excluding `index.bin`) yields `590,543 / 2,703,360 = 21.84%`. Because Alps packs `25×25` active cells × `62` frames (`38,750` active slots) into `32×32` × `66` (`67,584` padded slots), **42.66% of the Alps uncompressed stream is zero-padding**, making `21.84%` an optimistic lower bound for denser interior tiles on large domains; the uncompressed upper bound is carried alongside it below. In Part A's uniform `35×21` 9-frame fixtures, `series` built in `16.3–57.3 ms` (`2.20–6.76 MiB`, `23–29` objects) and `route-weather/v2` built in `18.1–46.6 ms` (`5.8–12.1 KiB`, `2` objects).

### Full-grid 10-model analytical sizing and R2 recurring cost

Using `routeWeatherLayout` over the full production dimensions in [models.json](../../packages/contracts/config/models.json), applying the measured Alps `0.bin` part ratio (`21.84%`) plus exact index byte counts, assuming 2 retained builds per model in R2 and `expectedRunsPerDay × 30` cycles/month at [Cloudflare Standard R2 rates](https://developers.cloudflare.com/r2/pricing/) (`$0.015/GB-month` decimal `10^9 B` storage, `$4.50/million` Class A PUTs):

| Model | Native grid | Map frames | Runs/day | Layout (tile / win) | Parts | Raw B / build (decimal) | Est. stored B / build (21.84%) | Storage USD/mo (2 builds) | Class A PUTs/mo | Gross Class A USD/mo |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `gfs` | 1440×721 | 72 | 4 | global (16 / 24 h) | 130 | 3.05 GB | 667.2 MB | $0.0200 | 15,720 | $0.0707 |
| `icon-eu` | 1377×657 | 72 | 4 | regional (32 / 6 h) | 84 | 2.72 GB | 595.7 MB | $0.0179 | 10,200 | $0.0459 |
| `icon-ch1` | 1566×733 | 33 | 4 | regional (32 / 4 h) | 5 | 147.5 MB | 32.2 MB | $0.0010 | 720 | $0.0032 |
| `icon-ch2` | 753×346 | 72 | 4 | regional (32 / 4 h) | 7 | 188.7 MB | 41.3 MB | $0.0012 | 960 | $0.0043 |
| `icon` | 105×113 | 72 | 2 | regional (32 / 6 h) | 2 | 47.2 MB | 10.3 MB | $0.0003 | 180 | $0.0008 |
| `rrfs` | 1799×1059 | 84 | 4 | regional (32 / 4 h) | 124 | 3.39 GB | 741.5 MB | $0.0222 | 15,000 | $0.0675 |
| `av-wrf` | 204×174 | 72 | 1 | regional (32 / 4 h) | 3 | 70.8 MB | 15.5 MB | $0.0005 | 120 | $0.0005 |
| `wrf-va-1km` | 156×114 | 72 | 1 | regional (32 / 4 h) | 1 | 5.9 MB | 1.3 MB | $0.0000 | 60 | $0.0003 |
| `wrf-nz-alps-1p5km` | 267×204 | 72 | 1 | regional (32 / 4 h) | 2 | 35.4 MB | 7.7 MB | $0.0002 | 90 | $0.0004 |
| `hrdps` | 2540×1290 | 48 | 4 | regional (32 / 4 h) | 105 | 3.30 GB | 721.9 MB | $0.0217 | 12,720 | $0.0572 |
| **Total (10 models)** | — | — | — | — | **463** | **12.97 GB** | **2.83 GB** | **$0.0850** | **55,770** | **$0.2510** |

Keeping `route-weather/v2` across all 10 models adds an estimated **`$0.336/month` gross** (`$0.085/month` storage plus `55,770` Class A PUTs, which fall within R2's 1 million/month free Class A tier). Even at the uncompressed `12.97 GB` (`12.08 GiB`) upper bound (eliminating the 42.66% Alps zero-padding bias completely), 2 retained builds (`25.94 GB`) cost `$0.389/month` storage (`$0.640/month` gross including Class A PUTs).

### Missing production inputs

- Monthly production request volume and edge Cache API hit ratio per endpoint (`/route-estimate`, `/route-pack`, `/profile`, `/sample`, `/series/pack`), needed to price account-wide R2 Class B reads (`$0.36/million` past 10 million free/month) and establish fleet p95.
- Per-model real-weather and sparse-coverage gzip ratios on unpadded interior tiles (global `gfs` ocean masking compresses further than dense Alps terrain; mountainous interior tiles without 42.66% edge padding compress less).
- Hosted GitHub Actions runner wall time for `stageRouteWeather` inside `forecast-series.yml` per model.

## Recommendation and next step

### Keep all four layouts (with revisit triggers)

1. **`route-weather` (`route-weather/v2`)**: keep for all 10 models. Cuts `/route-estimate` R2 reads 31.6× (`158 → 5`), R2 wait 21.7× (`65.0 ms → 3.0 ms`), and warm-isolate R2 bytes 20.9× vs `series` (`2.50 MiB → 122.1 KiB`) at `~$0.09–$0.34/month` (`$0.64/month` uncompressed upper bound). **Revisit trigger**: if `route-weather` stored bytes exceed 15 GB across retained builds, `stageRouteWeather` adds >60 s to the critical cycle publication path, or a single unified layout can serve both `/route-estimate` and `/route-pack` within 10 R2 reads per miss.
2. **`series` (`series/v1`)**: keep for map warming, offline downloads, and `gfs`/`icon-eu` fallback. Shares 7/7 payload keys between `/series/pack` and `estimate:series`. Expanding `AV_ROUTE_SERIES` beyond `gfs,icon-eu` adds zero benefit while `AV_ROUTE_WEATHER="*"` is active. **Revisit trigger**: revisit `AV_ROUTE_SERIES` only if `route-weather` is retired for a model or if `series` retention drops below 2 builds.
3. **`map-data` frames**: keep as canonical single-frame map and native 3D wind store and final `/route-estimate` fallback. **Revisit trigger**: only when native 3D wind moves out of per-frame shards.
4. **`surfaces` sample and profile shards**: keep as sole source of fine-grid 15-layer `/route-pack` v2 and 16–40 level `/profile` soundings. **Revisit trigger**: if a future versioned route-pack schema incorporates compact profile levels for Web v2 stops.

### Proposed next step (smallest change backed by the data)

**Step 1 — Fix Preview v1 suggestion scheduling and client timeout start** (`stopSuggest` in [route-planner.tsx:808, 843–845](../../apps/preview/src/features/route/route-planner.tsx), `armDeadline` in [client-xc-bytes.ts:41](../../packages/client/src/client-xc-bytes.ts)):

- **Bottleneck**: opening `#route-button` leaves `explicit = false` and queues `/route-estimate` at `priority: 'background'`. `admits()` (`client-request-scheduler.ts:133`) holds background tasks behind `!foregroundPending` (`syncSelectedAdmission()` in `display-ops.ts:140–142`), then queues them FIFO behind background map warming under the 20-slot / 20 MiB cap (`services.ts:20–35`) with `request.priority = 'low'` (`client-request-scheduler.ts:238`), while `armDeadline()` (`client-xc-bytes.ts:41`) counts down `DEFAULT_REQUEST_TIMEOUT_MS` (15 s; `format.ts:22`) before dispatch. Measured result: `/route-estimate` sits **`3,246–4,220 ms` queued after `av:route-suggest`** on phone (`8,339 ms` median / `12,445 ms` p95 warm-cache options wait despite `5 ms` Worker latency, approaching the 15 s abort cliff under contention).
- **Change**: send initial route-planner `/route-estimate` at `priority: 'foreground'` (matching Web v2's `createXcRoutes` in `routes.ts:110`) and arm `DEFAULT_REQUEST_TIMEOUT_MS` once the scheduler dispatches the network fetch (keeping an outer abort signal for user cancellation). Optionally defer the throwaway `13.6 km` (Alps `z=10.6` default) seed-line `/route-pack` fetch until the user edits or suggestions settle.
- **Expected saving**: eliminates post-mark scheduler queue delay (`331–768 ms` desktop, `3,246–4,220 ms` phone), cutting warm-cache `action → options` median on phone from `8.3 s` to `<= 4.0 s` (`p95 <= 5.5 s`, >9 s clear of the 15 s abort deadline) and removing `av:route-failed` timeout aborts under load.
- **Acceptance threshold**: `0` suggest failures across `n >= 10` paired phone and desktop visits on both cold-miss and warm-cache local `workerd`, `>= 50%` reduction in post-mark `/route-estimate` dispatch delay on phone and desktop, and zero regression in map `av:presented` or `pick → profile`.
- **Parity gate**: byte-identical `/route-estimate` request query, headers, and parsed `RouteEstimateResponse` JSON; pass `apps/preview/src/features/route/route-planner.test.tsx`, `packages/client/src/client-xc.test.ts`, and `pnpm study:route-reuse --part browser`.
- **Rollback**: revert `priority` in `stopSuggest` (`route-planner.tsx:845`) and deadline timing in `armDeadline` (`client-xc-bytes.ts:41`); zero API, R2, or cache-key impact.

**Step 2 (follow-on shared reuse) — Batch online `/route-packs` and unblock Web v2 launch-first preview**:

- **Bottleneck**: online route loading issues `7` separate `/route-pack` calls across open and pick in Preview v1 ([forecast.ts](../../packages/client/src/route/forecast.ts)) and `6` in Web v2 ([packs.ts](../../packages/feed/src/live/along/packs.ts)) despite `/route-packs` already sharing the `/route-pack` Worker Cache API (`42.5 ms` batched vs `52.8 ms` for 3 single cold blocks, `9.2 ms` vs `17.7 ms` warm). In Web v2, `createAlong` (`along/index.ts:74–84`) blocks `.route-side svg` behind `weeks.day()` across all stops (`<= 30 /profile + 30 /sample = 60` blocking calls across `MAX_STOPS = 10`, with `89–96` total concurrent page `/profile`+`/sample` calls initiated during pick) before starting `/route-pack`, adding `1,191–1,328 ms` desktop and `3,381–3,917 ms` phone wait after pick.
- **Smallest shared operation**: route multi-block online fetches through `/route-packs?blocks=...&day=...&version=2` in both clients, and in Web v2 start `/route-pack` concurrently with `weeks.day()` (unblocking initial preview once the launch stop and `/route-pack` settle while keeping full multi-stop `Hour` and `profile.derived` parity as remaining stops arrive).
- **Expected saving**: removes `3–5` HTTP round trips per route pick in both clients (`19–48%` faster multi-block pack retrieval on local `workerd`) and cuts Web v2 `pick → first detailed weather` median by `>= 40%` on phone (`3.4–3.9 s → <= 2.2 s`) by removing non-launch stops from the first-paint barrier.
- **Acceptance threshold**: `>= 40%` reduction in Web v2 phone `pick → first weather` median (`n >= 5` paired), `<= 2` `/route-packs` HTTP calls per route pick in both clients (replacing `6–7` single-block calls), and zero regression in `pick → line` or offline reopening time.
- **Parity gate**: identical decoded `RoutePack` arrays (`splitRoutePacks` vs single `routePack`) and identical settled Web v2 `Along.at(pos, ms)` values (`packages/feed/src/live/along/along.test.ts` and `packages/client/src/route/forecast.test.ts`).
- **Rollback**: switch client callers back to single-block `routePack()` and restore the `today.some(isOpen)` barrier in `along/index.ts:77`.

<details>
<summary>Repeat from the repository root</summary>

Pinned SHA `d2f93ae0d` (rebased onto `3f018bd9a`, docs/budget only). Node 22.23.4, pnpm 10.34.9, Wrangler 4.156.0, Playwright 1.64.0.
Fixture identifiers: Part A build `20261101T000000Z-00000000-0000-0000-0000-000000001625` (cycle `2026-11-01T00:00:00.000Z`, expires `2099-01-01T00:00:00.000Z`); Part B/C `ALPS_PRODUCT` (`alps-sample-fixture-v1`) started at `+48 h`, queried at Rofan (`47.4412, 11.7583`), frame `frames[8]` (`09:00` Vienna).

```sh
# Unit and parity tests
pnpm exec vitest run apps/api/test/xc.test.ts packages/xc/src/route-inputs.test.ts scripts/route-reuse-study.test.ts

# Full study (Part A 10-model replay + Part B local workerd + Part C Playwright Preview v1 & Web v2 + offline checks)
pnpm study:route-reuse --part all --samples 21 --browser-samples 5 --json /tmp/study-all-21-5.json
```

</details>
