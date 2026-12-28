# Launch heights and facing

Keep GLO-30 for both fallbacks. In the [12-site NZ
replay](https://github.com/avlayers/av-layers/issues/1491) on 22 December 2026,
the median absolute height change was 2 m at the seven fully covered sites. No
independent takeoff survey or verified sector table established an improvement.
The [launches in Otago without a finer source](otago-terrain.md) keep it too.

| Check | Result |
| --- | --- |
| Valid LINZ 1 m centre / complete windows | 9/12 · 7/12 |
| Complete windows among estimated wind rows | 5/8 |
| Median / worst absolute terrain change | 2 / 4 m overall · 1 / 2 m on the five reserved complete sites |
| Changed terrain-only height at 10 m rounding / widened wind | 1/7 · 0/7 |
| Changed catalogue height / wind at the original pin, including fallback | 0/12 · 0/12 |

Five of six reserved sites had complete windows. In frozen ID order, LINZ
minus GLO-30 at the seven supported pins was −4, −2, 0, −2, −2, +1 and
+1 m. The five complete reserved sites retained the same 10 m heights.

Three pins lacked a valid centre. Two more had a valid centre and partial
coverage. At Coronet Peak and Pukerua Bay, 44 of 2,337 and 225 of 2,173
grid cells touched gaps. Retain GLO-30 for the entire window in these cases.

**Height.** The takeoff evidence is insufficient to switch. At Skyline, 820 m
became 810 m after terrain rounding, but the supplied 780 m still won. The
intact replay in [#1491](https://github.com/avlayers/av-layers/issues/1491) used
the catalogue builder with the [structured-tag
fix](https://github.com/avlayers/av-layers/issues/1494).

For each complete site, take the largest absolute height change from the
four 30 m pin shifts. The median of these maxima was 15 m on both grids.

**Facing.** Retain source directions and the existing terrain fallback.
Three of 28 displaced masks differed between sources after widening. One
of the 20 estimated cases changed. Moving the Mt Dick pin 30 m north added SE as
possible on the lidar grid.
An independent direction check must resolve that change before adoption.

## Repeat flights at the pins

[Survey comparison and replay](https://github.com/avlayers/av-layers/issues/1502).
Five of 12 pin tiles listed multiple survey vintages. At two pins the
national mosaic matched a newer flight at every 1 m cell contributing
to the interpolated height. Compare against the older flight at the same
coordinates. Signed differences in metres use whole-metre terrain minus
the unrounded older height, all in EGM2008.

| Pin | Reference → newer survey | GLO-30 | Matched grid | Native 1 m |
| --- | --- | ---: | ---: | ---: |
| Pukerua Bay | Wellington 2013–14 → Porirua 2023 | +3.0 | +2.0 | +1.0 |
| Karioitahi E | Auckland South 2016–17 → Auckland 2024 | −4.5 | −4.5 | −0.5 |

The matched-grid median absolute difference fell from 3.7 to 3.2 m.
Pukerua Bay fails the full-window check. Karioitahi E, the sole reserved
pair, tied at 78 m. All three methods give 70 m and 80 m respectively
after 10 m terrain rounding. The flights can share survey control
and terrain can change between flights. Takeoff locations and usable
directions still need field checks.

## Surveyed ground away from launches

The [Ōpōtiki replay](https://github.com/avlayers/av-layers/issues/1502)
uses 19 [LINZ survey marks](https://www.arcgis.com/home/item.html?id=c44618bf8a47432ebcafb295db764e48)
outside the 12 launch areas. Correct each ellipsoid height for the
documented mark offset and EGM2008 undulation. Reserve the final nine by code.
Matching grid spacing leaves a physical difference. Copernicus measures the
surface including trees and buildings. LINZ classifies ground returns.

| Absolute error (m) | GLO-30 | Matched LINZ | Native 1 m |
| --- | ---: | ---: | ---: |
| Median at whole metres | 0.79 | 0.70 | 0.32 |
| Median on reserved marks | 0.68 | 0.52 | 0.45 |
| Median after 10 m rounding | 3.40 | 3.48 | 3.40 |
| Worst underestimate after rounding | 6.16 | 8.55 | 4.90 |

The arithmetic includes rounded zeroes. Search hides them as unknown
at two GLO-30 and four LINZ marks. On the 15 shared nonzero outputs the
rounded medians are 1.79, 2.22 and 1.79 m respectively.
At mark 1500, 374 m on the matched grid rounds to 370 m against a
378.55 m reference. Neither finer source improved the 10 m median.
The nominal matched-grid gain is smaller than the marks’ 0.35 m
vertical tier tolerance. Survey control may be shared with the lidar.

## Repeat

Run the [matched-grid script and frozen
IDs](https://github.com/avlayers/av-layers/issues/1491) at `bef3c0fb` with
catalogue `29e9e0ade4be`. Reserve the final six sites. Bin
[LINZ](https://data.linz.govt.nz/layer/121859-new-zealand-lidar-1m-dem/) 1 m
centres into GLO-30 cells and add NZGeoid2016 minus EGM2008. Use `patchWindow`
and `launchGround` at the pin and 30 m each way on both axes. Require every
contributing cell in all five windows. Each decoded 1,501² float32 window takes
8.59 MiB before scratch. Two replays reproduced all 60 rows (SHA-256 prefix
`9acf66754b2ec4f8`). The two geoid grids total 85.8 MB. Survey lineage across
seams and local datum checks remain open.

[Catalogue attribution](../../apps/preview/src/features/sites/README.md#licences)
and [Copernicus](../../THIRD_PARTY_NOTICES.txt). Sourced from the LINZ Data
Service and licensed by Toitū Te Whenua Land Information New Zealand for
re-use under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
