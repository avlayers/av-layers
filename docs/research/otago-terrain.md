# Otago launch terrain

Keep GLO-30 in the sampled gaps. On 21 December 2026 UTC, none of the 29
uncovered launches had a valid 1 m cell in the national mosaic or a matching
regional survey. An upstream refresh of those sources would leave the seams.

The [NZ launch replay](launch-terrain.md) checks full slope windows and pin shifts.

## Coverage

[Mapterhorn z14 polygons](https://mapterhorn.com/coverage/) over catalogue
29e9e0ade4be matched the [16 December
baseline](https://github.com/avlayers/av-layers/issues/530#issuecomment-7755445084).
Of 38 ParaglidingEarth points strictly inside 44–45.4°S and 168–169.8°E, nine
had NZ and GLO-30, including Coronet Peak and Skyline Gondola. The remaining 29
had GLO-30 alone, including Treble Cone. In Australia, Red Bluff had au5h and
GLO-30. Donna Buang and Mt Dandenong had GLO-30 alone.

Each pair straddles a source boundary inside one tile
([Queenstown](https://single-archive-tiles.mapterhorn.com/coverage/14/15865/10493.mvt),
[Lake Hāwea](https://single-archive-tiles.mapterhorn.com/coverage/14/15896/10465.mvt)).
Counts are valid cells out of 25 around the containing pixel. Heights are
centre samples in metres. All 42 coverage tiles and requested windows loaded.

| Point | Lat, lon | NZ polygon | National 1 m | Regional 1 m | 8 m | GLO-30 |
| --- | --- | --- | ---: | --- | ---: | ---: |
| Queenstown west | −45.0493, 168.611 | no | 0 | 2016 0, 2021 0 | 608 | 622 |
| Queenstown east | −45.0493, 168.612 | yes | 25 | 2016 25, 2021 0 | 630 | 647 |
| Hāwea launch | −44.6092, 169.283 | no | 0 | 2022–23 0 | 351 | 350 |
| 95 m west | −44.60929, 169.281807 | yes | 25 | 2022–23 25 | 350 | 347 |
| SnowPark | −44.8871, 169.084 | no | 0 | no sheet | 1469 | 1471 |
| Mt Maude | −44.6202, 169.218 | no | 0 | 2022–23 0 | 848 | 846 |

At 25 of the 29 launches the [national LiDAR](https://nz-elevation.s3.ap-southeast-2.amazonaws.com/new-zealand/new-zealand/dem_1m/2193/collection.json)
window was entirely −9999. Four launches fell on absent sheet CB10.
Only five regional subtiles matched. Southland and West Coast (2020–24)
returned zero valid cells at Barrier Knob, Rob Roy and Mt Awful. Wānaka
(2022–23) did the same at Hāwea and Mt Maude. The
[March 2025 Cardrona survey](https://nz-elevation.s3.ap-southeast-2.amazonaws.com/otago/cardrona_2025/dem_1m/2193/collection.json)
stops short of SnowPark's CB12_10000_0404 subtile.

The [2012 Geographx DEM](https://data.linz.govt.nz/layer/51768-nz-8m-digital-elevation-model-2012/)
and GLO-30 both returned 25 cells at all 29 points. Absolute centre
differences had a median of 5.8 m and peaked at 43.7 m at Rob Roy.
These compare different footprints and surfaces without ground truth.
LINZ describes the 8 m product as cartographic interpolation from 20 m
contours. Treat the finer spacing as insufficient evidence of slope detail.

[Mapterhorn and contributors](https://mapterhorn.com/attribution),
[Copernicus](../../THIRD_PARTY_NOTICES.txt), [Toitū Te Whenua LINZ](https://github.com/linz/elevation),
Geographx, Otago Regional Council, Queenstown-Lakes District Council, Environment
Southland and West Coast Regional Council ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
Launches © [ParaglidingEarth](https://www.paragliding.earth/),
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
