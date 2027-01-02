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

## How to check

Run the [driver](../../scripts/web-scrub.ts) from the repository root. Use the same supported time, build and model on both revisions.

```sh
pnpm build:site
pnpm scrub:web --device phone --height lift --rate 5
pnpm scrub:web --axis day --device desktop --rate 4
pnpm scrub:web --url "$V2_URL" --time "$VALID_TIME" --zoom 6 --model gfs --wifi
```

The driver reports pointer events, selected slots, sheet counts and thumbnail hashes. It checks traversal. It cannot identify which forecast produced a pixel. For the table, temporary build probes also recorded the source times, build IDs and read states at colour draw and nonempty wind stroke. A separate pass read 56 × 60 thumbnails on both canvases. A callback is a sample before display composition. An alpha hit does not prove full coverage, and a transparent no-lift forecast may be correct.

- Drag from 09:00 to 16:00 or from noon on day +1 to noon on day +4 after 1.1 s of dwell. Send moves about every 16.7 ms independently of the app. Wait up to 6.5 s for the destination and another 400 ms, then reverse. Each workload starts in a new browser context.
- Use 390 × 844 at DPR 2, 4 GB hint, 4× CPU throttle, 5 Mbit/s, 100 ms latency. Change the network type for Wi-Fi. Use 360 × 740 at DPR 2, 2 GB hint, 6×, 1.6 Mbit/s, 220 ms and Save-Data for the slow phone. Desktop is 1440 × 900 at DPR 1, 8 GB hint, 1×, 50 Mbit/s and 30 ms.
- Serve gzip responses for recorded Windmark API paths locally, filling absent requests from the public API in the initial comparison. Block third-party land requests and service workers. The builds included probes and the timing matrix preceded final bundle grouping. These are weather timings. They exclude a complete basemap and live CDN variability.
- Require complete reads, including both requested endpoints with no pending remainder. Count slots within half an hour and require agreement within the combined half-steps of the 24-step colour and 50-step wind interpolators. For the stricter callback test use each interpolator's half-step against the requested fractional time. Complete-read scoring can reject correct single-hour fallback when the other endpoint is unavailable.

Keep the release on hold until the fast cold cases improve, no long holes or stale overlays survive, cost and tail targets pass repeated paired runs and physical Android and Safari checks confirm the result. No production rollout, cache limit increase, new storage, API format or model change is required to test this branch.
