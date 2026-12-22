# Launch heights and facing

Keep GLO-30 for both fallbacks. In the [12-site NZ replay](https://github.com/avlayers/av-layers/issues/1491)
on 22 December 2026, the median absolute height change was 2 m at the
seven fully covered sites.
No independent takeoff survey or verified sector table established an improvement.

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

**Height.** No independent reference favours a switch. At Skyline,
820 m became 810 m after terrain rounding, but the supplied 780 m still won.
The intact replay in [#1491](https://github.com/avlayers/av-layers/issues/1491) used the [catalogue builder](../../scripts/sites.ts)
with the [structured-tag fix](https://github.com/avlayers/av-layers/issues/1494).

For each complete site, take the largest absolute height change from the
four 30 m pin shifts. The median of these maxima was 15 m on both grids.

**Facing.** Retain source directions and the existing terrain fallback.
Three of 28 displaced masks differed between sources after widening. One
of the 20 estimated cases changed. Moving the Mt Dick pin 30 m north added SE as
possible on the lidar grid.
An independent direction check must resolve that change before adoption.

## Repeat

Run the [matched-grid script and frozen IDs](https://github.com/avlayers/av-layers/issues/1491)
at `bef3c0fb` with catalogue `29e9e0ade4be`. Reserve the final six sites.
Bin [LINZ](https://data.linz.govt.nz/layer/121859-new-zealand-lidar-1m-dem/)
1 m centres into GLO-30 cells and add NZGeoid2016 minus EGM2008.
Use [patchWindow and launchGround](../../scripts/site-terrain.ts) at the pin
and 30 m each way on both axes. Require every contributing cell in all five
windows. Each decoded 1,501² float32 window takes 8.59 MiB before scratch.
Two replays reproduced all 60 rows (SHA-256 prefix `9acf66754b2ec4f8`).
The two geoid grids total 85.8 MB. Survey lineage across seams and local
datum checks remain open.

[Catalogue attribution](../../apps/preview/src/features/sites/README.md#licences)
and [Copernicus](../../THIRD_PARTY_NOTICES.txt). Sourced from the LINZ Data
Service and licensed by Toitū Te Whenua Land Information New Zealand for
re-use under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
