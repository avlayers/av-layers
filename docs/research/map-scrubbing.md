# What the map showed while time moved

**Hold for cold performance.** In the Alpine phone replay, after the opening weather had been visible for 1.1 seconds, all six intermediate hours and both intermediate days appeared for each wind height. Starting the drag immediately still exposed gaps. A fast drag at wide zoom could miss every intermediate slot.

## How to read the comparison

Main `609bb729c` and the compact wind implementation in PR #2744. Each line is a fresh Chrome profile, one observation per build. Auto, Top MSL and wind at Stubai, Austria, 3–6 January 2027, unless specified. TOL means wind at top of lift. The camera, date, drag and archived runs match. The first hour is 09:00. Day comparisons start at noon. Chrome desktop ran with phone emulation and network shaping. These results do not establish physical phone performance or tail latency.

Each cell shows **intermediate visits · contact · longest gap**. Count a visit only when the selected intermediate slot had both complete colour and wind draws together and one visible colour sheet. Contact is the fraction of drag time meeting that test, including endpoints. A gap is time without that match. Release is the first complete matching destination after pointer up. A stationary selector gets no credit, even if the original map was complete the entire time.

A source stamp follows the actual canvas colour draw and a nonempty wind stroke. Source reads must be ready without a pending remainder. The stamped times must both be within half an hour of the selected hour and agree to within the combined renderer rounding. These are animation callback observations. They cannot prove physical screen presentation or that each location has weather. A separate check also requires nonempty thumbnails from both canvases.

### First drag after 1.1 seconds on the opening map

| Gesture | Main | PR | Release in ms |
| --- | ---: | ---: | ---: |
| Phone, TOL, z10.6, 4 days/s | 0/2 · 19% · 637 ms | 2/2 · 65% · 138 ms | 429 → 6 |
| Phone, TOL, z10.6, 5 h/s | 0/6 · 11% · 1259 ms | 6/6 · 82% · 45 ms | 2302 → 17 |
| Phone, surface, z10.6, 4 days/s | 0/2 · 19% · 620 ms | 2/2 · 77% · 61 ms | 463 → 1 |
| Phone, surface, z10.6, 5 h/s | 0/6 · 11% · 1264 ms | 6/6 · 86% · 37 ms | 2296 → 16 |

The phone's first matching 09:00 pair took 4,875 → 2,036 ms for TOL and 4,874 → 1,994 ms for surface. For the opening, forward, settle and return of the five-hour-per-second run, map transfers were 2.86 → 1.43 MB for TOL and 2.86 → 1.05 MB for surface. Bytes include observed partial transfers. The browser can abort before reporting bytes.

### First drag with no added dwell

| Gesture | Main | PR | Release in ms |
| --- | ---: | ---: | ---: |
| Phone, TOL, z10.6, 4 days/s | 0/2 · 19% · 633 ms | 2/2 · 60% · 168 ms | 450 → 120 |
| Phone, TOL, z10.6, 5 h/s | 0/6 · 5% · 1348 ms | 1/6 · 10% · 1155 ms | 2300 → 745 |
| Phone, surface, z10.6, 4 days/s | 0/2 · 17% · 641 ms | 2/2 · 68% · 86 ms | 392 → 4 |
| Phone, surface, z10.6, 5 h/s | 0/6 · 7% · 1326 ms | 6/6 · 63% · 206 ms | 2280 → 2 |

The gesture begins after the first complete pair, including the driver's time to find the control. The app never waits for neighbours to mark the first pair ready. The 1,155 ms TOL hole here matters even though the first reverse showed all six intermediate hours.

### Other speeds, devices, layers and zooms

| Gesture | Main | PR | Release in ms |
| --- | ---: | ---: | ---: |
| Desktop, TOL, z10.6, 4 days/s | 0/2 · 16% · 620 ms | 2/2 · 79% · 66 ms | 196 → 18 |
| Desktop, TOL, z10.6, 5 h/s | 6/6 · 71% · 141 ms | 6/6 · 90% · 19 ms | 10 → 10 |
| Phone, TOL, z10.6, 0.33 days/s | Selector stayed still | 2/2 · 97% · 84 ms | — → 15 |
| Phone, TOL, z10.6, 0.33 h/s | Selector stayed still | 6/6 · 99% · 70 ms | — → 8 |
| Phone, TOL, z10.6, 1 days/s | 0/2 · 16% · 2503 ms | 2/2 · 92% · 84 ms | 58 → 15 |
| Phone, TOL, z10.6, 1 h/s | 0/6 · 5% · 6675 ms | 6/6 · 96% · 58 ms | 2033 → 13 |
| Phone, TOL, z13, 16 h/s | 0/6 · 18% · 398 ms | 4/6 · 23% · 84 ms | 842 → 248 |
| Phone, TOL climb, z10.6, 5 h/s | 0/6 · 11% · 1275 ms | 4/6 · 50% · 554 ms | 2329 → 115 |
| Phone, TOL speed, z10.6, 5 h/s | 0/6 · 7% · 1350 ms | 6/6 · 74% · 176 ms | 2499 → 2 |
| Phone, TOL, z13, 5 h/s | 1/6 · 14% · 1200 ms | 6/6 · 83% · 40 ms | 686 → 1 |
| Phone, TOL GFS, z4, 5 h/s | 0/6 · 7% · 1318 ms | 0/6 · 6% · 1316 ms | 914 → 830 |
| Phone, TOL, z4, 5 h/s | 0/6 · 7% · 1316 ms | 0/6 · 6% · 1296 ms | 1316 → 1224 |
| Phone, TOL, z6, 5 h/s | 0/6 · 6% · 1467 ms | 0/6 · 10% · 1332 ms | 4613 → 4543 |
| Phone, surface, z10.6, 0.33 days/s | Selector stayed still | 2/2 · 97% · 81 ms | — → 16 |
| Phone, surface, z10.6, 0.33 h/s | Selector stayed still | 6/6 · 99% · 68 ms | — → 2 |
| Phone, surface, z10.6, 1 days/s | 0/2 · 17% · 2486 ms | 2/2 · 93% · 73 ms | 54 → 2 |
| Phone, surface, z10.6, 1 h/s | 0/6 · 5% · 6693 ms | 6/6 · 98% · 28 ms | 2031 → 14 |
| Phone, surface, z13, 5 h/s | 1/6 · 16% · 1152 ms | 6/6 · 86% · 37 ms | 696 → 16 |
| Phone, surface, z6, 5 h/s | 0/6 · 8% · 1323 ms | 0/6 · 11% · 1258 ms | 2415 → 1891 |
| Save-Data, TOL, z10.6, 5 h/s | 0/6 · 7% · 1317 ms | 0/6 · 5% · 1297 ms | 5644 → 1027 |

Explicit GFS reduced opening time at z4 in this sample. It also missed every intermediate slot. Keep Auto selection unchanged here. Changing the model for a wide view needs coverage of the requested hours and products and matching point, launch and legend behaviour. At z13 the very fast gesture gave only about 62 ms per hour. At 0.33 slots/s a stationary hold on main could swallow the drag. Retain help on long press and accept sustained deliberate travel.

### Reversal and independent checks

| Gesture | First return after release | Fresh profile with pixel check | Fresh profile after 3 seconds |
| --- | ---: | ---: | ---: |
| Phone, TOL, z10.6, 4 days/s | 2/2 · 91% · 32 ms | 2/2 · 62% · 145 ms | 2/2 · 67% · 108 ms |
| Phone, TOL, z10.6, 5 h/s | 6/6 · 90% · 28 ms | 6/6 · 80% · 67 ms | 6/6 · 75% · 129 ms |
| Phone, surface, z10.6, 4 days/s | 2/2 · 91% · 20 ms | 2/2 · 65% · 149 ms | 2/2 · 71% · 76 ms |
| Phone, surface, z10.6, 5 h/s | 6/6 · 89% · 26 ms | 6/6 · 85% · 42 ms | 6/6 · 88% · 33 ms |

Four further sessions each swept forward, back, forward and back in a single touch. Another four did so with release and settlement between sweeps. These showed **64/64** and **64/64** intermediate visits respectively. The server saw 533 map data GETs, 0 containing a tile or descriptor that had finished earlier, and 41 retrying at least one interrupted tile. Expand each single, span or pack by build, frame, product and tile before comparing. The count excludes point and launch requests, counts different footprints separately and covers only the tested sessions. It cannot guarantee no network access after eviction, panning, expiry or a build change.

For the 24 ordinary two-leg sessions the server saw 1524 → 1695 map data GETs. Retrying interrupted tiles accounted for 391 → 200 GETs. Prefetch and smaller products can increase the count even as they reduce transferred bytes. The prolonged wide-zoom and Save-Data gaps remain a release concern.

At noon with TOL loaded, clicks through climb, wind speed and Top MSL took 313/326/327 → 258/75/27 ms on the phone and 315/313/314 → 116/56/30 ms on desktop to show both layers with no previous colour sheet. Climb now needs the velocity field on demand. A first new stroke or colour alone can appear sooner.

## What ships in the branch

- The [map data API](../data.md) projects immutable verified WND2 data on a cache miss. Surface is the exact first vector and status. TOL keeps those surface values, with upper levels for native lift and the cloud-cap interpolation brackets. Whole columns survive uncertain donor bounds. The upper-air footprint snaps to fixed quarters of the tile, including the bilinear margin. Counts and budgets apply to authenticated input, including fine tiles. No new per-run batch or database migration is required.
- A stable build, frame, product and tile span identify a read. The client sorts packed spans, splits verified results into individual cache entries, and can take surface from any complete TOL rectangle. Different upper-air footprints stay distinct. Use the existing HTTP response cache and authenticated source ranges. Avoid browser range stitching and raw camera or gesture parameters. This preserves reusable whole responses, although different packs still have different edge keys. Roll out the API first. Older servers fall back to standard columns.
- The renderer chooses the visible pair. The time control supplies an axis and position. The map gives priority to the selected colour and wind, advances by selectable hours, follows direction and speed, and keeps nearby in-flight reads through reversals. The feed owns the existing byte budgets, expiry, request sharing and eviction. The compact mobile window can cover five upcoming hours, two same-time days and one previous hour when room permits. A day step looks through a prepared day and starts one unresolved neighbour at a time. Save-Data disables speculation.
- Removed the two-stage surface margin loader. A single lift reader supplies height, wind, climb and full forecasts. Only climb and full forecasts need thermal velocity. Full profiles, offline data and overviews preserve their own resolution and sampling paths. The close-view path never substitutes a coarse overview just for speed. The earlier coarse trial changed lift and surface decisions.

## Accuracy and release limits

Compared both builds at 1,581 positions in each of 26 time, height and zoom combinations. Of 41,106 points, 40,576 had wind. No colour value, surface flag or wind availability changed. Two vectors differed by less than 0.00000004 m/s in either component, consistent with the float32 surface cache. The independent synthetic checks covered missing levels, terrain, no lift, cap brackets and bilinear edges. This is sampled evidence, not a general proof.

The timing runs used local HTTP/2 and gzip, archived public responses and the actual projection functions applied to the pinned source bytes. The browser cache was cold per session. Service workers, external land tiles and analytics were excluded. This isolates the weather path and omits real CDN misses, cold object reads, deployment, network variability and basemap contention. Separate value audits had some missing background requests. Do not treat local timing as live edge evidence. Measure cold and warm edge response times, source reads, memory, actual mobile paint and repeated tail latency before rollout.

## How to check

Run the [driver](../../scripts/web-scrub.ts) from the repository root. Use the same supported time, build and model on both revisions.

```sh
pnpm build:site
pnpm scrub:web --device phone --height lift --rate 5
pnpm scrub:web --axis day --device desktop --rate 4
pnpm scrub:web --device phone --axis day --height surface --rate 0.33 --repeat
pnpm scrub:web --device phone --height lift --rate 5 --repeat --pause-ms 0
pnpm scrub:web --url "$V2_URL" --time "$VALID_TIME" --zoom 6 --model gfs --wifi
```

The driver reports pointer events, selected slots, sheet counts, thumbnail hashes and weather request outcomes. `--repeat` adds a second round trip. `--pause-ms` sets the dwell before each leg. The `before` and `after` indexes delimit request starts in `weather`. An unfinished request has no confirmed outcome. It checks traversal. It cannot identify which forecast produced a pixel. For the table, temporary build probes also recorded the source times, build IDs and read states at colour draw and nonempty wind stroke. A separate pass read 56 × 60 thumbnails on both canvases. A callback is a sample before display composition. An alpha hit does not prove full coverage, and a transparent no-lift forecast may be correct.

- Drag from 09:00 to 16:00 or from noon on day +1 to noon on day +4 after 1.1 s of dwell. Send moves about every 16.7 ms independently of the app. Wait up to 6.5 s for the destination and another 400 ms, then reverse. Each workload starts in a new browser context.
- Use 390 × 844 at DPR 2, 4 GB hint, 4× CPU throttle, 5 Mbit/s, 100 ms latency. Change the network type for Wi-Fi. Use 360 × 740 at DPR 2, 2 GB hint, 6×, 1.6 Mbit/s, 220 ms and Save-Data for the slow phone. Desktop is 1440 × 900 at DPR 1, 8 GB hint, 1×, 50 Mbit/s and 30 ms.
- Serve gzip responses for recorded Windmark API paths locally, filling absent requests from the public API in the initial comparison. Block third-party land requests and service workers. The builds included probes and the timing matrix preceded final bundle grouping. These are weather timings. They exclude a complete basemap and live CDN variability.
- Require complete reads, including both requested endpoints with no pending remainder. Count slots within half an hour and require agreement within the combined half-steps of the 24-step colour and 50-step wind interpolators. For the stricter callback test use each interpolator's half-step against the requested fractional time. Complete-read scoring can reject correct single-hour fallback when the other endpoint is unavailable.

Keep the release on hold until the fast cold cases improve, no long holes or stale overlays survive, cost and tail targets pass repeated paired runs and physical Android and Safari checks confirm the result. No production rollout, cache limit increase, new storage, API format or model change is required to test this branch.
