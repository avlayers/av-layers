# Route and point terrain

Keep the zoom 10 pack limit and eight-tile route budget. The [22 December
2026 replay](https://github.com/avlayers/av-layers/issues/1492) compared
12 short legs against the same terrain archive at zoom 12. A finer grid
changed the measured extrema. [Ridge crossings](#ridge-crossings) test separate surveys.

| Metric | Zoom 10 | Zoom 11 | Zoom 12 |
| --- | ---: | ---: | ---: |
| Median / worst high shortfall vs z12 (m) | 7 / 30 | 2 / 12 | — |
| Median / worst low excess vs z12 (m) | 3 / 17 | 0 / 5 | — |
| Median / worst absolute difference from eight Swiss crest stations (m) | 6 / 39 | 4 / 17 | 4 / 7 |
| Legs with a separate final approach pixel | 0 | 0 | 6 |
| Cold requests / WebP bytes | 16 / 2,634,472 | 18 / 2,277,200 | 19 / 2,743,090 |
| Forecast height retained at 30 Swiss points | 9 | 9 | 8 |

For each leg, high shortfall is `max(0, high₁₂ − high)` and low excess is
`max(0, low − low₁₂)`. The subscript marks the zoom 12 reference. Station
heights are point checks affected by buildings and offsets.

Adding adjacent rows at zoom 10 left the worst high shortfall at 30 m and
worsened median absolute high disagreement from 7 to 12 m. On a 269 km leg,
zoom 9 used six tiles. An uncapped zoom 10 needed eleven for a 6 m higher
maximum. Offline packs lack zoom 11 and its byte cost varies by route.

The [point rule](../../apps/preview/src/features/point/point-session.ts)
keeps valid forecast ground within 50 m inclusive. At JUN east, the map
sample went from 3,514 to 3,512 m at zoom 11. Selected ground changed from
3,563.07 to 3,512 m. At GUE west the choice shifted 69.38 m and switched
back at zoom 12. These were the only two source switches from zoom 10 to 11.

On a post-hoc grid from 0 to 5,000 m MSL every 50 m, four zoom 10 maxima fell below
a level crossed at zoom 12. Five levels inside a synthetic zoom 12 AGL
interval (low + 100 m to high + 300 m) fell outside the zoom 10 interval.
The shared source leaves actual clearance and airspace misses unscored.

## 3D display check

[#1520](https://github.com/avlayers/av-layers/issues/1520) uses the shaded
relief source for a separate mesh on demand. The [camera](../../apps/preview/src/features/map/terrain-view.ts)
scales the view. [Glide](../../apps/preview/src/features/glide/README.md#calculation)
keeps its own ground samples and hides the airborne line on disagreement.

Little Berg, GFS 22 Dec 2026 06Z. At 10Z, from −29.05940, 29.39560 to
−29.04485, 29.40630, turning the view preserved 602 ft AGL and 2.5 mi²
at 8:1, 36 km/h and +10 m. Raising the minimum to 200 m kept the −54 ft
margin visible. Still air gave 733 ft AGL.

At 12Z a turn moved the midpoint of the visible bounds enough to change
the selected MSL level. Using the camera centre fixed it. At 2,500 m MSL
the 2,794 m crest stayed masked and the two lower sites kept 25 and 22 km/h.
Repeat at the surface, 750 m AGL, 3,500 m MSL and top of lift. Compare
identical coordinates since rounding the pointer to a screen pixel shifted
the dry top by up to 6 m. These checks measure display consistency.

[Reopening 3D](https://github.com/avlayers/av-layers/issues/1524) after a pan
and an hour step could briefly expose the basemap. In Chrome 159 at z10.7
one render lacked the Field on both Lift and Cloud base. A cached module
still needs time to colour the image. Waiting for the first upload kept both
Fields present on every sampled terrain frame. Repeat with a cancelled entry
and check the Clock against the selected hour. Glide shows its own reach
image in place of the Field.

[Tilt and hour changes](https://github.com/avlayers/av-layers/issues/1526)
use the same route. In Chrome 159 at 390 × 844, 2× density, delay successive
DEM requests by 0, 55, 110 and 165 ms in rotation. Sample the map at 96 × 64
on each render. Waiting for coverage alone still showed the ocean colour on
19.5% of this inland view. Keeping the mesh level during loading and colouring
its decoded parents under the detailed relief cut the cold peak from 28.9%
on main to 0.42%. The largest arrival label step fell from 100 to 15 px.
First pitch moved from 152 to 362 ms with 14 tile requests in both runs.
These are single traces. The wait depends on the network and device.

Compare the raw canvases during entry. The distant ground still gains
shading as more detailed tiles arrive.

| View | Before | After |
| --- | --- | --- |
| Phone at 48° | [Main](img/tilt-mobile-before.webp) | [Staged](img/tilt-mobile-after.webp) |
| Desktop near 47° | [Main](img/tilt-desktop-before.webp) | [Staged](img/tilt-desktop-after.webp) |

At z10.7, step one hour forward and back on Lift and Cloud base in 3D.
Wind led the Field on five renders across the four steps. Waiting for the
selected image upload removed all five. Repeat with a failed upload and
hide the Field during a pending change to check the old hour disappears.

[Faster entry](https://github.com/avlayers/av-layers/issues/1528) starts the
level mesh alongside the Field. For a flat view well inside one parent tile,
request the parent sampled by MapLibre 6.16 first. Restore the full zoom
range after source metadata arrives, even if the tile stalls. An early
render can precede that metadata. Near an edge or at an existing tilt keep
the usual order. Recheck the sampled zoom when upgrading MapLibre.

Replay the recorded DEM responses with 70 ms transport plus the stagger
above. Across three paired runs against 3b84d6b3, median click to first
pitched render fell from 350 to 217 ms cold and 271 to 136 ms on repeat.
Requests held at 14 and 12 respectively. Median cold time to idle fell
from 916 to 798 ms. No sampled frames had holes. Peak ocean colour was
0.46% before and 0.42% after. A peripheral sampler can still arrive a
frame late as the view expands. With ordinary caching and no readback,
medians were 161 to 128 ms cold and 69 to 53 ms on repeat. These are
desktop Chrome phone emulations on one route.

At ten phone sizes, check both pin centres, badge bounds and controls
after Fit, 3D, Fit again and 2D. Conflicts fell from 17 of 40 states to
zero. Compare the 280 × 568 [before](img/glide-compact-before.png) and
[after](img/glide-compact-after.png) and the 640 × 320
[before](img/glide-short-before.png) and [after](img/glide-short-after.png).
With a 200 m minimum the 602 ft AGL arrival still falls short of 656 ft.
If the two points project together the dot can touch the launch icon.
Drag the badge to move the arrival.

Compare [Field and Glide](img/terrain-desktop.webp) and [phone views](img/terrain-portrait.webp)
at 1.25×. GFS by NOAA, relief © [Mapterhorn](https://mapterhorn.com/attribution),
sites by ParaglidingEarth (CC BY-SA 3.0), OpenFreeMap © OpenMapTiles,
data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

## Repeat

Run the [frozen point table and route script](https://github.com/avlayers/av-layers/issues/1492)
against `bef3c0fb`. Walk ±0.02° longitude at each latitude with 200 entries.
For the long control use 46.5° N, 6.24–9.76° E. Two runs reproduced all 38
readings. The 66-tile manifest SHA-256 starts `ca32ac960cc5390d`. All tiles
were opaque 512². [Malformed images](https://github.com/avlayers/av-layers/issues/1495)
were tested separately. Warm replays issued no new requests. Synthetic pack
tests cover offline control flow. Device memory and field latency still
need measurement.

Station metadata from [MeteoSwiss](https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn/ogd-smn_meta_stations.csv).
[Mapterhorn attribution](https://mapterhorn.com/attribution/) includes
swisstopo, LINZ and Copernicus.

## Swiss levelling check

Both finer zooms merit a profile test. Keep the pack limit. On 22 December
2026, [#1503](https://github.com/avlayers/av-layers/issues/1503) compared
`groundAlong` with 23 of 30 [national levelling marks](https://www.swisstopo.admin.ch/en/swiss-national-levelling-network-ln02)
near the ten Swiss centres. Subtract each documented bolt offset from
its LN02 height to estimate the adjacent surface. Seven marks were excluded.

| DEM minus surface (m) | Zoom 10 | Zoom 11 | Zoom 12 |
| --- | ---: | ---: | ---: |
| Median absolute | 1.0 | 0.7 | 0.6 |
| Worst low / high | −5.7 / +19.0 | −4.3 / +9.0 | −3.3 / +4.5 |
| Median absolute at 11 reserved marks | 2.0 | 0.7 | 0.6 |
| Worst low / high there | −2.2 / +16.5 | −0.6 / +6.5 | −1.2 / +4.0 |

The three zooms read whole metres. At the Nätschen retaining wall the
error went from +0.7 to −4.3 m at zoom 11. At the Stechelberg path,
moving 2 m west changed the samples by 22, 12 and 6 m respectively.

Levelling is independent of raster sampling. The marks share the Swiss
reference frame with [swissALTI3D](https://www.swisstopo.admin.ch/en/height-model-swissalti3d).
Prior control use and [per-pixel source](https://github.com/mapterhorn/mapterhorn/issues/350)
remain uncertain. A +1 m terrain shift reversed both reserved median gains.
Only eight marks passed the horizontal reliability flag, three reserved.
These road and building checks span 17 m to 8.3 km from the centres.
A separate [ICESat-2](https://nsidc.org/openaltimetry/about) search found no
qualifying track in four test areas. The ridge study below extends the point checks.

Levelling data © swisstopo. [Mapterhorn attribution](https://mapterhorn.com/attribution/).

## Ridge crossings

Fix which pixels count in each interval before spending more on terrain
([#1512](https://github.com/avlayers/av-layers/issues/1512), then
[#1513](https://github.com/avlayers/av-layers/issues/1513) for finer zooms).
On 22 December 2026, [#1511](https://github.com/avlayers/av-layers/issues/1511)
replayed 200 entries per leg against separate airborne lidar surveys.
The [frozen cuts](https://github.com/avlayers/av-layers/issues/1511#issuecomment-7943927591)
cross steep ridges over 1.6–1.7 km. Each leg contributes its worst local
high shortfall (survey minus planner) and low excess (planner minus survey).
Take positive differences over matching half-spacing intervals. Sample
the 1 m ground grids at 7,961 positions, about 20 cm apart.

| Eight crossings, metres | Zoom 10 | Zoom 11 | Zoom 12 | Zoom 13 probe |
| --- | ---: | ---: | ---: | ---: |
| Median / worst high shortfall | 23.55 / 27.72 | 13.53 / 20.06 | 9.21 / 17.06 | 5.46 / 11.72 |
| Median high shortfall on three reserved legs | 23.54 | 13.51 | 8.84 | 4.52 |
| Worst low excess | 36.35 | 20.01 | 13.63 | 12.63 |
| Median of per-leg median absolute errors at entry points | 6.67 | 3.17 | 1.92 | 0.98 |
| Worst absolute error in whole-leg maximum | 12.78 | 5.28 | 1.78 | 1.49 |

The four New Zealand lines use three surveys. Every contributing cell in
the [archived input](https://github.com/mapterhorn/mapterhorn/tree/75407544002f63586da54dcd9fc29f38228b62ad/source-catalog/nz)
matches another flight. Exclude one cut with voids and three with partial
point-cloud footprints. The four Idaho lines share one flight predating
both listed 1 m sources. The worst zoom 12 low excess falls in a gap in
the current Idaho 1 m inputs. Excluding this crossing leaves a median
high shortfall of 9.59 m at zoom 12 across the remaining seven.
Final tile lineage, common control and vertical
offsets remain uncertain. NZ heights use EGM2008, Idaho NAVD88. Decimals
preserve replay results. On the Porirua flank the 17.06 m zoom 12 miss
falls to 8.84 m against the newer survey.

Reversing the same lines at zoom 10 changed 29 of 1,600 highs and 34 lows
by up to 33 and 34 m. The [walk](../../apps/preview/src/features/route/route-ground.ts)
assigns both diagonal neighbours to one distance and can miss part of a
crossed cell. Intersecting cell spans with each interval cuts worst low
excess to 25.44 m. Worst high shortfall stays 27.72 m. Bilinear sampling
cuts median high shortfall to 10.82 m but increases the worst absolute
crest error to 13.51 m.

Zooms 11 and 12 passed the 25% improvement screen on all and reserved legs,
including separate ±2 m vertical shifts and reversal. Prototype finer
terrain along short routes only. Both used eight cold requests across the
eight legs. For a 60 km square the median terrain tile count rises from
58 to 107 or 236. Keep existing packs and measure clearance, airspace,
offline recovery and device cost before changing defaults.

[SkySight’s 100 m spacing](https://skysight.io/news/100-metre-wind-and-ridge-forecast/)
describes a wind forecast. Test [Ridge lift](ridge-lift.md)
against matched wind and vertical air velocity at 50 m AGL. Score lee
flags and missing coverage separately. Direct benchmarking requires
[permission](https://skysight.io/tos/).

Adapted under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
from [Struble (2019), NCALM via OpenTopography](https://doi.org/10.5069/G98050QQ)
and the LINZ Data Service, Toitū Te Whenua Land Information New Zealand,
Otago Regional Council, Queenstown Lakes District Council, Greater Wellington
Regional Council, Porirua City Council and Upper Hutt City Council.
[Survey credits and replay](https://github.com/avlayers/av-layers/issues/1511) ·
[Mapterhorn attribution](https://mapterhorn.com/attribution/).
