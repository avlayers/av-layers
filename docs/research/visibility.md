# Surface visibility beside thermal stars

[Issue 1517](https://github.com/avlayers/av-layers/issues/1517) freezes the
question, sources, cases and stop conditions. At Norfolk on 14 June 2008
[clear skies and smoke](https://www3.epa.gov/pmdesignations/2006standards/final/TSD/SuppTSD_ch8.pdf#page=19)
coincided with ¾ SM at 11:20 UTC and at least 10 SM at 13:51. There are
no matching AV stars. [Surface visibility](../science.md#visibility) adds
information that a sky icon cannot convey.

## Issued runs

Cutoff 22 December 2026 11:50 UTC. Compare [69cb9337](https://github.com/avlayers/av-layers/tree/69cb93374a2ca0fea1dd80524d31a38e99988e1f)
with the same retained builds loaded with the optional field. Use the
latest run and the most recent distinct cycle at least 24 h 30 min old
per model. All cycles were at 06 UTC. Creation times below are UTC.
Activation times are unknown. Repeating both sides after
[the point-card performance change](https://github.com/avlayers/av-layers/pull/1519)
at 5068f7bc gave identical results.

| December | Model | Build | Created | Native cell indices in site order |
|---|---|---|---|---|
| 21 | GFS v18 stars | `20261221T102148Z-57aeb789-67f6-42d2-80e1-3b3cf14d1026` | 10:21:48.740 | 305695, 298486, 289741, 656456 |
| 21 | RRFS v18 stars | `20261221T091726Z-e9c8080c-89c7-412f-a1cb-e5a72750c8fb` | 09:17:26.496 | 978382, 1032278, 1056708 |
| 22 | GFS v19 stars | `20261222T105815Z-75aab5d3-ed0f-495f-a34e-bfc56902ed1a` | 10:58:15.309 | 305695, 298486, 289741 |
| 22 | RRFS v19 stars | `20261222T105803Z-e5c32f9c-0e10-42a4-bb4a-35259cfcbc0e` | 10:58:03.517 | 978382, 1032278, 1056708 |

Sites in order were KORF (36.90, −76.20), KCHO (38.14, −78.45),
KDEN (39.86, −104.67) and Alice Springs (−23.70, 133.88, older GFS only).
Use New York, Denver and Darwin local time. Replay both `day` and
`forecast` via `ApiClient.pointSeries` with terrain off, retaining
`/sample` gust overrides and the native `/profile` donor. Station extracts
use different interpolation. Compare each pre-existing scalar cell,
`assessHour` result, ordered frame and `dayStrip` window on every local
date. Count a frame once even when the forecast step exceeds an hour.

| Run | Frames | Hazard frames | Local days | Windows | Eligible frames | Missing VIS |
|---|---:|---:|---:|---:|---:|---:|
| GFS 21 | 416 | 239 | 31 | 11 | 13 | 416 |
| RRFS 21 | 252 | 148 | 12 | 1 | 1 | 252 |
| GFS 22 | 312 | 109 | 23 | 0 | 0 | 0 |
| RRFS 22 | 252 | 99 | 12 | 1 | 2 | 0 |

All 1,232 frames, 595 hazard assessments and 13 windows matched.
Alice Springs supplied 13 eligible frames. Denver supplied one older
RRFS frame and both current eligible frames (f014–015, 3★ each).
The overlapping day loads matched separately across 1,008 frames,
50 local days and 6 windows. No paging failures or extra requests.
GFS used 16 requests per site for day and 18 for forecast, RRFS 12 for
either. Older responses were identical. The additional bytes below
sum the three sites per model. Gzip is local recompression per response.

| v19 load | Added bytes | Added gzip bytes | Largest decoded page, bytes |
|---|---:|---:|---:|
| GFS day | 23,653 | 2,145 | 37,537 |
| GFS forecast | 34,066 | 2,897 | 146,237 |
| RRFS either | 27,334 | 2,473 | 77,234 |

## Would an exclusion add information?

Use raw metres before display rounding. The 1,500 m group is a subset
of the 5,000 m group. Assessment flags overlap. The union counts a rain or
showers hazard, wet advisory or low-cloud flag once per frame.

| v19 model | Below m | Count | Rain or showers | Wet | Low cloud | Union | Any hazard | Eligible lost |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| GFS | 5,000 | 29 | 24 | 24 | 9 | 29 | 29 | 0 |
| RRFS | 5,000 | 19 | 13 | 13 | 8 | 18 | 13 | 0 |
| GFS | 1,500 | 21 | 19 | 19 | 6 | 21 | 21 | 0 |
| RRFS | 1,500 | 7 | 2 | 2 | 6 | 7 | 2 | 0 |

Only Denver RRFS f034 (3,010 m, ½★) fell outside that union. Its
0.125 mm/h at −9.15 °C already triggered the [snow icon](../../apps/preview/src/features/point/point-weather.tsx).
A low-cloud flag need not produce a visible hazard. RRFS at KCHO
(f032–036) gave 39–206 m with no thermals and no hazard. The distance
still matters when thermal lift is absent.
Both v19 eligible frames were at 60 km. The 14 other eligible frames
lacked VIS. A synthetic 4★ window with a middle dip or gap exercises the
conflict absent here. No extra hits, misses or false alerts can be
estimated for AV at +12/+24 h. Per model the six older US pairs lack
VIS and the six newer pairs had yet to mature.

## Separate observation check

For KORF, [NOAA GFS](https://registry.opendata.aws/noaa-gfs-bdp-pds/)
0.25° nearest surface VIS at 37°N, 76.25°W (12 km from the test point)
rounded to 24,135 m for both leads from 20 December 18Z and 21 December
06Z. Match a routine [METAR](https://aviationweather.gov/data/api/) within
15 minutes, earlier tie. At 21 December 05:51 and 17:51 and 22 December
05:51 UTC, the nearest reports were nine minutes early, [QC C](https://madis.ncep.noaa.gov/madis_sfc_qc_notes.shtml),
[10 SM or more](https://www.weather.gov/asos/Visibility.html). The middle
report served two leads. At either threshold there were four correct
negatives, zero hits, misses, false alerts or unknowns, and only three
distinct observations. Keep these pairs separate from AV stars.

## Point card

The [revised plan](https://github.com/avlayers/av-layers/issues/1517#issuecomment-7951064754)
uses the experimental map boundary of 5 km. Below it the existing
warning chip shows a 14 px Visibility glyph. The chip is amber alone.
Other warnings keep their colour and come first. Hover or tap for
the surface distance. A missing glyph can also mean no reading.
An older save retains its other warnings and may lack visibility
until replaced.

Replay the metric card with the profile wind at 750 m, terrain off,
no map wind override, launch sectors or airspace. All 48 frames below
5 km already had a chip. Of those, 42 had a hard hazard, four showed
amber wind cautions and two showed rough air aloft alone. At KCHO the five
no-lift hours all showed rough air aloft and four had wind cautions.
Overall, 44 of the 48 had no usable lift. Map wind can change the
rough-air flag. The isolated warning, clear sky with low visibility
and conflict with a recommended window are synthetic checks.

Across the 1,232 forecast cards, 284 showed rough air aloft, including
18 below 5 km. On the [compact row](https://github.com/avlayers/av-layers/issues/1517#issuecomment-7951401076)
the rough-air and grid-edge symbols keep their names on inspection.
The replay checked the original warning glyphs in order, severity,
accessible names and underlying values, including the overlapping
1,008 day cards.

![Synthetic phone and desktop cards before and after](img/visibility.webp)

The first implementation made the card taller and the wider chip
intercepted taps intended for adjacent controls. A tap on the final
glyph could also open Sounding at 568 × 320. The point card now stacks
actions on narrow screens, wraps symbols within their button and keeps
the distance out of the temporary rating hint.

In 136 paired Chromium views, all 105 expected visibility glyphs
opened the correct warning, including 43 mixed cases. All 390 chart
action centres remained reachable and six expanded views matched
pixel for pixel. Positions changed in 37 cards. The clock, sky graphic
and stars held in every case.

At 300–311 px wide by 280 px high the card can cover the centre of
the model picker, leaving at least a 44 px square on the left. At
200% text the header and lift height can still clip, and Settings
can remain obscured. Some touch padding is shared with adjacent
controls. Physical devices and pilot interpretation remain untested.

## Limits

Clear reports test neither obscuration detection nor the cost of falsely
excluding useful windows. A single surface cell can miss valley fog or
smoke on a route. The archive supports display parity only. Retain v19
and the current window rule. Any future rule needs independent matched
low-visibility events and eligible controls against existing cues.

## Response fingerprints

For each build in table order, hash the sorted unique lines
`sha256(URL) SPACE sha256(decoded body) LF` in lowercase hex with SHA-256.
The 271 responses include run metadata and both sets of point requests.

- `d1f62be582c07c2f230988943ced753e8dea8546fd09b1d9eb4c22f0509b4be0`
- `d09f44414bde9e6457e044f5d6a6b752c178f4d93e43a9d73fce471df839fc77`
- `a62fc4896cb965810db810d71b020723639bdc356a7979a9ab50d4bac0eabeec`
- `ded39c024d935c92781dab70b1009369d8471e52111728b4241ea9bf6c006d3e`
