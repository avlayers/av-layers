# Route and point terrain

Keep the zoom 10 pack limit and eight-tile route budget. The [22 December
2026 replay](https://github.com/avlayers/av-layers/issues/1492) compared
12 short legs against the same terrain archive at zoom 12. A finer grid
changed the measured extrema. Independent profile accuracy remains open.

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
qualifying track in four test areas. Independent ridge profiles, airspace
effects and field costs remain open.

Levelling data © swisstopo. [Mapterhorn attribution](https://mapterhorn.com/attribution/).
