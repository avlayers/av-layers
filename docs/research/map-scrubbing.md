# What the map showed while time moved

**Hold for cold mobile performance.** The change shortens the wait for wind at top of lift (TOL) on opening and release. It does not sustain five new hours per second on the phone. Removing old ink makes the missing forecast more visible. The quick return to the first hour is particularly misleading if measured alone.

## Screen observations

Windmark v2 at Stubai (47.12° N, 11.33° E), 3–6 January 2027, main `ad1f267f7` → candidate. These are single forward gestures, with a separate pixel check on selected cases. Small timing differences are inconclusive. Local headless Chrome 159 ran alongside other work. This is diagnostic evidence and does not establish percentiles.

A visit counts once when the selected intermediate hour or day had **both** complete colour and wind draws together without any overlapping old colour sheet. Contact is the share of drag time meeting that slot test, including the endpoints. Gap is the longest interval missing that test. Release is the first complete sample at the destination following pointer up. All times are in ms. Unless noted, Top MSL and TOL wind were on at zoom 10.6 with Auto.

| Cold gesture | Visits | Contact | Gap | Release |
| --- | ---: | ---: | ---: | ---: |
| Phone, 1 hour/s | 0 → 6 of 6 | 5 → 30% | 6,671 → 926 | 2,219 → 15 |
| Phone, 5 hours/s | 0 → 0 of 6 | 10 → 6% | 1,280 → 1,316 | 2,444 → 967 |
| Same session, 5 hours/s back | 0 → 1 of 6 | 9 → 19% | 1,306 → 1,133 | 13 → 1 |
| Phone, 4 days/s | 0 → 0 of 2 | 17 → 17% | 631 → 647 | 482 → 450 |
| Phone, 16 hours/s at z13 | 0 → 0 of 6 | 4 → 10% | 434 → 408 | 882 → 494 |
| Phone, surface wind, 5 hours/s | 0 → 0 of 6 | 11 → 5% | 1,294 → 1,313 | 2,398 → 2,360 |
| Phone, surface wind, 4 days/s | 0 → 0 of 2 | 17 → 17% | 636 → 632 | 511 → 444 |
| Phone, speed colours, 5 hours/s | 0 → 0 of 6 | 5 → 7% | 1,350 → 1,280 | 2,581 → 1,139 |
| Phone, climb colours, 5 hours/s | 0 → 0 of 6 | 8 → 6% | 1,328 → 1,311 | 2,399 → 1,023 |
| Phone, Wi-Fi policy, 5 hours/s | 0 → 0 of 6 | 11 → 6% | 1,258 → 1,315 | 2,817 → 987 |
| Slow phone with Save-Data, 5 hours/s | 0 → 0 of 6 | 7 → 10% | 1,329 → 1,276 | 5,716 → 3,168 |
| Desktop, 5 hours/s | 6 → 6 of 6 | 46 → 89% | 155 → 29 | 30 → 11 |
| Desktop, 4 days/s | 0 → 2 of 2 | 16 → 70% | 620 → 97 | 99 → 12 |

- **Cold phone at 5 hours/s.** The first complete weather pair took 4,171 → 3,001 ms. At least one sheet was absent for 62 → 84% of the drag. Visible tags at least half an hour away fell from 27 to 9%. The map transferred 4.59 → 3.20 MB over opening, forward, settling and return, including observable partial transfers. An independent reverse-order thumbnail check also found 0/6 and 61 → 88% absent. At 1 hour/s the second check saw 0 → 6/6, with only 46% contact on the candidate.
- **Prepared phone.** After visiting each time with the link temporarily unthrottled, 5 hours/s showed all six hours on both builds. Both spent 89% of contact on the matching slot. A stricter fractional check at the following callback within 25 ms improved from 85 to 97% of moving time, or 69 to 93% with pixel reads enabled. At z13 and 16 hours/s all six appeared, but that callback metric was only 74 → 85%. Visiting ahead can cost data and evict entries. It does not guarantee residency.
- **Day changes.** On desktop main actually drew both new days, with an old colour copy still visible each time. Both stacks of colours should not get credit as an unambiguous forecast. The prepared phone showed the same issue. Its pixel check went from 0 → 2 clean days, 15 → 89% contact. Desktop day timings include archive misses.
- **Layer changes.** At local noon, with the layers pane open and TOL wind already loaded, phone clicks through climb, wind speed and Top MSL showed the first complete exposed ink with a new wind stroke in 150/89/31 → 145/90/35 ms. Waiting until the old sheet was gone took 326/327/323 → 145/90/35 ms. Desktop took 314/320/307 → 86/57/27 ms for the latter. Exposed colour pixel counts matched. There were ten missing background responses on main desktop. At 09:00 climb was ready but the sampled image was transparent. Animating wind or changing the legend alone proves little.

### Check against the committed renderer

With the candidate first and the recorded weather responses frozen, the same four cold comparisons had zero archive misses. At 5 hours/s the phone still saw no intermediate pairs and the longest gap was 1,282 → 1,298 ms. Opening improved from 4,327 to 3,055 ms and release from 2,546 to 1,009 ms. At 1 hour/s the change again reached all six instead of zero, with 5 → 43% contact. The day sweep still missed both, with release **worse** at 455 → 529 ms. Desktop showed all six on both builds, with 50 → 89% contact but a slower opening at 546 → 762 ms. These single reruns do not resolve the startup or release regression limits.

## The remaining constraint

For the phone's first ICON-CH1 frame `f020`, native wind went from 16 to six tiles, 1,332,070 → 503,082 transfer bytes. Resolution and admission still use the original view. The exact TOL sampler alone requests a smaller snapped margin with the neighbouring interpolation cells. Other heights cache the first sample in roughly 220 m bins and need the original margin. Sampling 12,648 locations at each of 09:00 and 13:00 across eight camera/model combinations found zero differences in wind, surface flag or lift value, including missing values. Of 25,296 points, 22,552 had wind and 5,451 had wind aloft. This checks the sampled views only.

At 5 Mbit/s a 200 ms slot allows at most 125,000 bytes **for everything** before latency, decoding and drawing. A six-tile wind read of this size would take about 805 ms of throughput alone. A warm edge cannot remove that transfer. A small next experiment is a build-time, independently cacheable native TOL product keyed by build, frame and fixed tile. Include lift and surface wind, flags, and the donor heights needed at cloud base. Compare against the ordinary reader at cell borders, missing lift, cloud caps and height transitions. Reject it if it changes pilot-visible decisions or if detail plus preview increases session bytes. The existing coarse overviews change lift and surface decisions when forced at close zoom.

**Wide zoom.** At Stubai the opening pair on Auto used ICON-CH1 at z4 and z6. With explicit GFS, candidate opening was 3.07 → 2.63 s at z4 and 7.25 → 4.68 s at z6. Each still missed all six cold 5 hours/s visits. The recorded fields include missing regional coverage at wide zoom. [GFS coverage and cadence](../reference.md#gfs-gfs-soaring) also have limits. A future Auto overview should require coverage of the requested products and time, identify the model, and coordinate the map, point forecast, launch and legend. Keep explicit model choices. This PR leaves source selection unchanged.

## Surface wind and revisiting a time

A second phone pass used the same camera, link and archive. Each session started with a fresh browser profile. After the first pair and 1.1 s of dwell, drag forward at the rate below, reverse fast, repeat fast and return at the original speed. Wait for the destination (up to 6.5 s) plus 400 ms between gestures. Fast means 5 hours/s or 4 days/s. Cells show visited intermediate slots, share of contact with the selected pair and longest miss. All 12 sessions had zero archive misses.

| First pass | Surface | TOL |
| --- | ---: | ---: |
| 0.33 hours/s | 6/6 · 89% · 1,258 ms | 6/6 · 99% · 103 ms |
| 1 hour/s | 0/6 · 4% · 6,720 ms | 6/6 · 47% · 662 ms |
| 5 hours/s | 0/6 · 7% · 1,304 ms | 0/6 · 6% · 1,322 ms |
| 0.33 days/s | 2/2 · 79% · 1,304 ms | 2/2 · 98% · 77 ms |
| 1 day/s | 0/2 · 17% · 2,487 ms | 2/2 · 55% · 706 ms |
| 4 days/s | 0/2 · 15% · 650 ms | 0/2 · 21% · 619 ms |

At 0.33 slots/s the original gesture handler never left the initial time on any of the four forward drags. The explanation appeared before the finger cleared tap distance. After a hold, the time bars now accept deliberate horizontal travel past twice that distance. A stationary hold, small slip or vertical movement keeps its meaning. The slow rows above use this fix. The other rows predate it. First recognition on the slow hour drag took 1.6 s, near half an hour of travel. Contact can count the initial frame during that time. Reject any frozen selector before interpreting contact.

**What downloaded again?** Over 48 legs the local replay server received 700 map data GETs. None included a previously completed tile or descriptor. Compare build, frame, kind and tile number after expanding spans, including packed responses. During contact on the 12 fast revisits following fast first passes, 135 of 139 GETs repeated a URL after a cancelled request. Of those, 109 followed a partial transfer. Neither height showed a single intermediate pair on any of those 12 legs. The app keeps completed work over these short traces. Cancellation prevents much of the rest from ever finishing. The count excludes other endpoints and says nothing about long sessions, memory pressure or new builds.

**Reversal without lifting.** Four more cold sessions swept the same path four times in one touch. Only one of 64 intermediate opportunities showed both layers. In four separately primed sessions all 64 appeared, with at least 90% matching contact on every leg. Priming visited the time slots on an unthrottled link before restoring the phone link. It establishes what the renderer can do with available inputs. It is an optimistic control. Repeating that experiment with 35 s idle before first contact again reached 64 of 64. The largest gap across both prepared groups was 20 ms. This does not test eviction under pressure.

### What to change next

1. **Publish the exact native surface records separately.** A native surface user needs the first vector and status plus the applicable masks. At this view it still receives 16 full wind tiles per hour. Extracting these nine bytes per column from eight ICON-CH1 hours reduced the wind bodies from 10,620,348 to 172,915 gzip bytes in comparable groups, before new envelope costs. All 32,768 records matched. A local transfer simulation expanded them for the existing surface decoder, with unused upper levels unavailable. At 1 hour/s, visits improved from 0/6 to 6/6 and contact from 4% to 97%. At 5 hours/s only 1/6 appeared and at 4 days/s neither day appeared. Never feed this representation to a height or TOL reader. Overviews already have separate modes.
2. **Give a small window of visible weather time to finish.** Start with the current pair, the visible hours and the same local hour on nearby days. Resolve each time to its own run and model first. Order by estimated time to touch, keep the reverse path, and share outstanding work with the foreground. During a sweep, cancel queued distant work first. Retain nearby incomplete objects only within the existing byte and concurrency limits. Never pin a whole week of columns, block the current pair, or change Save-Data behavior. Keep completed objects in the existing bounded caches.
3. **Make requests shareable.** Key immutable responses by format, build, product, resolution, fixed spatial tile and fixed time interval. Compare hourly objects with short aligned time groups. Keep mutable discovery separate. Use full compressed responses for small groups. Test ranges only for independently decodable indexed blocks, checking actual edge hits, origin reads, partial cancellations and total bytes. Arbitrary viewport packs and a large transfer needed before the first frame both have costs. Keep rendering and interpolation independent of HTTP policy.
4. **Require correctness for TOL.** Preserve the original donor brackets, cloud caps, terrain, surface fallback and missing flags. A single vector evaluated at a cell centre is insufficient for a height varying across a cell. Compare against the full reader before changing pilots' values.

**Optimistic transfer test.** A replay-only experiment sent the exact surface records and map inputs for a known route in one extra response at the first frame request. It still used the app's ordinary map reader. With 1.1 s dwell, two runs of the 401 KB hour package showed 6/6 at 5 hours/s and 86% matching contact. Two runs of the 303 KB day package showed only 1/2 at 4 days/s, with 32–35% contact. With no added dwell both missed every intermediate slot. This experiment knew the future paths, used extra in-memory storage, and paid the transfer on the throttled link. It tests whether collapsing round trips can help. It cannot establish a viable production cache key or predict a hit rate.

For release, run both heights at every rate above, with immediate contact, normal dwell, uninterrupted reversals, a slow pass then a flick, and a repeat after 35 s and under memory pressure. Cross midnight and model boundaries. Alternate the hour and day bars, change colour and height and return, pan away and back, and cross both sides of each detail threshold. Cover the full time range and both phone and desktop layouts. Track selected versus requested times, joint draws, fractional lag, worst gap, first paint, input latency, interrupted bytes, redundant completed reads and evictions separately. A destination appearing on release earns no intermediate credit. Check repeated runs and real devices before rollout.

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
