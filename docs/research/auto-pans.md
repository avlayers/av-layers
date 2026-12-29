# Wind before Auto on a pan

Keep wind preparation behind Auto. In [#1294](https://github.com/avlayers/av-layers/issues/1294)
the trial saved 123–186 ms of wind latency on an uncovered Colorado pan,
but left almost the entire slow centre check in the way. On the second normal
pair final launch fits took 113 ms longer. Rejecting the held run wasted three
reads on a weak link. The small sample cannot rule out slowing the winner.

At `7c767314`, start with `pnpm bench:scrub --url <preview> --gestures` on
Colorado RRFS 2026-12-20 06Z f008
(`20261220T085713Z-7d67d370-9cfd-4575-ab70-13897d5a8d0b`). The script steps
hours before panning. To compare Auto with current runs, open fresh contexts at
`?model=auto&lat=39.75&lon=-105.25&z=8&ref=agl&wheight=surface&renderQuality=full&benchObserver&t=2026-12-21T14:00:00.000Z`.
Chrome 159, 1280 × 800 at 1×, public API at 625,000 B/s and 100 ms via CDP.
After final fits, drag from (550, 380) in 12 steps, hold 240 ms and release. Go
right 88 px and back, then 425 px to −106.4173° and back. Repeat the large pair
in reverse test order. In Virginia start at 38.65°, −78.50° and use 425 px to
−79.6673°. Delay each Auto sample by 2,600 ms for slow runs.

- A runs current Auto. B locally starts one private wind source on uncovered
  move-end alongside Auto, for the held build and selected hour only. Skip
  device builds, constrained links, expired runs, covered parked jobs and
  blocked admission. Abort on motion or mismatch. Adopt only on confirmation
  of build, frame, bounds, height and reference. Then allow normal publication
  and warming. The trial prepared surface overviews. Both runs drew native wind when GFS won.
- Colorado held RRFS f014
  (`20261221T033155Z-4eeba49e-be01-4a69-920d-db4a4050c7a4`). Rejecting its
  sample locally selected GFS f014
  (`20261221T043154Z-50929c2c-301d-4f08-ab13-ce0c25c4ffe8`). Virginia crossed
  from WRF-VA-1km f026 (`20261220T125502Z-4915ca8e-8ff8-4e4c-b6c6-19f470d25952`)
  to HRDPS f014 (`20261221T034148Z-1f1b96fa-dc9b-48b6-93f8-576132997ae8`). Both
  changes reversed on return.

Each cell is one round trip in ms, **out / back**, from settle to the winning
wind draw or to final fits in the sites layer. Zero means already covered.
Fits require no pending checks or samples. They can precede the trail draw.

| Drag | Wind A | Wind B | Fits A | Fits B |
|---|---:|---:|---:|---:|
| Colorado 88 | 0 / 0 | 0 / 0 | 196 / 187 | 135 / 221 |
| 88 slow | 0 / 0 | 0 / 0 | 2,715 / 2,718 | 2,720 / 2,722 |
| Colorado 425 | 368 / 201 | 182 / 201 | 873 / 184 | 729 / 185 |
| Repeat | 282 / 132 | 159 / 134 | 709 / 120 | 822 / 118 |
| 425 slow | 2,869 / 3,017 | 2,736 / 3,018 | 3,039 / 3,009 | 2,912 / 3,012 |
| Slow repeat | 2,877 / 2,735 | 2,736 / 2,732 | 3,049 / 2,719 | 2,893 / 2,723 |
| Virginia 425 | 1,065 / 187 | 900 / 154 | 2,007 / 786 | 1,541 / 743 |
| Virginia slow | 3,874 / 2,851 | 3,719 / 2,755 | 5,064 / 3,442 | 4,358 / 3,342 |
| Colorado rejected | 1,431 / 150 | 1,252 / 152 | 1,898 / 736 | 1,625 / 739 |
| Colorado device replay | 57 / 23 | 52 / 37 | 615 / 14 | 594 / 17 |

Pinned RRFS covered 88 px throughout. At 425 px wind took 58 / 0 and 55 / 0 ms,
fits 709 / 0 and 726 / 0 ms. Pinning skips the delayed sample. For device replay,
serve recorded Colorado API responses with `x-av-device: 1` and fail cache misses
offline. B skipped preparation. This isolates the device path from pack installation.

On the four Colorado outbound 425 px wins, three selected-hour requests
(12,325–12,375 B including headers) moved ahead alongside one sample and
two rain reads. The same tiles served the winner once. On rejection these
were three extra requests (12,332 B), alongside four other requests. Virginia
discarded cached work both ways with zero extra reads. Every post-settle wind
install matched the winner. Fits, hazards and gusts matched by launch across
each pair. Colorado had 40–45 final readings. Virginia had eight on HRDPS
and four plus four unsupported on WRF.
