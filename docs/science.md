# Science and sampling

[`@av/soaring`](../packages/soaring/README.md) and
[`@av/thermodynamics`](../packages/thermodynamics/README.md) solve dry thermal
lift for a single atmospheric column. [`@av/forecast`](../packages/forecast/README.md)
runs the column solver across a grid, gates daylight cells with
[`@av/solar`](../packages/solar/README.md), and interpolates values for tiles and
point queries. See [data](data.md) for output units and status meanings.

## Input fields

[models.json](../packages/contracts/config/models.json) selects source grids,
fields, levels and intervals. The [indexed adapter](../apps/batch/src/indexed-grib/README.md)
supplies GFS and RRFS isobaric heights and temperatures; the
[split adapter](../apps/batch/src/split-grib/README.md) supplies ICON-EU and ICON per-column
pressure and temperature and HRDPS isobaric heights and temperatures. Full-level
heights average adjacent half levels; the bottom half level must match model
terrain. All sources provide terrain, surface pressure, 2 m temperature and
specific humidity, and sensible and latent heat flux. Indexed and split sources
also supply precipitation accumulations.

ICON's 2 m specific humidity comes from `TD_2M` and surface pressure. Its
boundary-layer depth is the height, interpolated between model levels, where the
bulk Richardson number referenced to the lowest level's virtual potential
temperature first reaches 0.25
([Seidel et al. 2012](https://doi.org/10.1029/2012JD018143)). A column that stays
below 0.25 reports its top retained level.

Specific humidity converts to mixing ratio via $r = q / (1 - q)$. Below-ground
profile levels are screened before column derivation; levels with missing
pressure are marked invalid. A [normalized frame](../packages/forecast/src/inputs.ts)
stores each field as a `Float32Array` paired with a binary `Uint8Array`
missingness mask.

[Frame derivation](../packages/forecast/src/frame.ts) evaluates solar elevation
across each cell's trailing interval and valid time using
[`@av/solar/grid`](../packages/solar/src/grid.ts) (`minimumSolarElevationDeg = -0.833°`).
Dark lift cells with known ground elevation emit `STATUS_NO_LIFT`.
Precipitation uses the trailing interval at all hours. For `regional-daylight`
products, [daylight frame selection](../packages/forecast/src/daylight.ts) keeps
hours with daylight in the covered grid and keeps the full candidate list when
none qualify, including polar night.

## Statistical windows

The [indexed](../apps/batch/src/indexed-grib/intervals.ts) and
[split](../apps/batch/src/split-grib/acquire.ts) adapters verify continuous statistical
windows in GRIB2 metadata and pass them to
[`@av/forecast/intervals`](../packages/forecast/src/intervals.ts):

- For two means sharing start $a$, the trailing `[t1, t2]` mean is
  $\frac{(t_2 - a)\,\overline{X}_{[a,t_2]} - (t_1 - a)\,\overline{X}_{[a,t_1]}}{t_2 - t_1}$.
- GFS recovers hourly fluxes and precipitation from its configured reset windows.
- RRFS selects preceding-hour mean `SHTFL` and `LHTFL` and preceding-hour
  accumulated `APCP` directly. [NOAA's surface inventory](https://www.nco.ncep.noaa.gov/pmb/products/rrfs/rrfs.t06z.2dfld.3km.f004.conus.grib2.shtml)
  also lists instantaneous fluxes and run-total precipitation; decoded windows
  must match the requested trailing interval.
- ICON-EU and ICON `ASHFL_S` and `ALHFL_S` are run-averaged (`0..h`) downward fluxes;
  differencing consecutive hours and negating yields the preceding-hour upward
  flux (`f001` negates its `0..1h` mean directly).
- HRDPS `SHTFL_Sfc` and `LHTFL_Sfc` are instantaneous upward surface fluxes, and
  `APCP-Accum1h_Sfc` is the preceding-hour precipitation accumulation. HRDPS
  descriptors therefore give its flux layers, the flux inputs of its methods and
  its flux-driven soaring layers `valid-time` support, not interval means.
- Small negative precipitation differences within combined GRIB packing error
  clamp to `0`; larger negative rates become `unavailable`.
- Lift pairs the trailing-interval surface heat fluxes (HRDPS: the valid-time
  snapshot) with the valid-time temperature profile.

## RRFS and Windgrams

RRFS uses [NOAA's CONUS Lambert output](https://www.nco.ncep.noaa.gov/pmb/products/rrfs/)
through the shared indexed adapter and dry-column solver. Its supplied surface
pressure and preceding-hour heat-flux means feed the existing terrain-column
calculation. Historical Windgrams RRFS profiles used instantaneous heat fluxes.

With equal inputs, the lift equations reproduce Windgrams 2.3 velocities and
usable depths on the archived `rrfs-blanchard-published.json` profile.

## Lift depth and usable top

`dry-lenschow-1p2-v2` (isobaric) and `dry-lenschow-1p2-model-levels-v2`
(model levels) lift a dry parcel from the surface at `dryLapseRateKperM = 0.0098 K/m`
([`@av/thermodynamics/constants`](../packages/thermodynamics/src/constants.ts)).
Profiles require ascending heights above ground with gaps $\le 1,000\text{ m}$.
Neutral levels within the propagated Float32 temperature and height rounding
bound continue the search. The first strictly negative parcel excess
after a resolved level gives a linearly interpolated crossing
(`SUPPORT_PARCEL_CROSSING`); without a crossing, depth caps at the highest
profile level (`SUPPORT_PROFILE_TOP`), leaving the atmospheric top unresolved.
If the first level is negative, extrapolate its environmental temperature to
ground using the first two levels' lapse rate clamped to zero through the dry
lapse rate, or the dry lapse rate for one level. Nonpositive surface excess
gives zero depth; otherwise interpolate the crossing from ground.

Screening levels at model ground can introduce jumps. For surface temperature
20 °C and levels (500 m, 21 °C), (1000 m, 14 °C), (1500 m, 11 °C), terrain
499 m gives zero depth while terrain 500 m screens the first level and gives
789.47 m depth.

Deardorff convective velocity $w_*$ (`m/s`) scales the Lenschow updraft profile
in [`@av/soaring/velocity`](../packages/soaring/src/velocity.ts). Usable lift
requires updraft velocity to exceed `sinkRateMps` (`1.2 m/s` default in
[`@av/soaring/parameters`](../packages/soaring/src/parameters.ts)); the upper
crossing with `sinkRateMps` sets the usable thermal depth ([column.ts](../packages/soaring/src/column.ts)).

Native-column diagnostics ([native.ts](../packages/soaring/src/native.ts)) feed
`thermal-top-msl`, `thermal-velocity`, the cloud regime and the star rating.
They need `minimumThermalLevels` levels above `minimumLevelAglM` and take the
parcel crossing first. When the parcel is already negative at the first such
level and the surface is convective (sensible plus `shallowLatentHeatCoefficient`
weighted latent flux), depth is the model PBL height capped at that level
(`model-pbl-fallback`), else the height a surface excess of
`shallowTemperaturePerFlux` per W/m², capped at `maximumShallowTemperatureC`,
reaches (`heat-flux-fallback`). Missing surface pressure is filled
hydrostatically from the first level above `minimumLevelAglM`.

The cloud limit that caps the usable top is the surface LCL
([native.ts](../packages/soaring/src/native.ts)). A stratus or fog layer below
it leaves the ceiling alone; the first level whose dew-point spread over liquid
water is within `nearSaturationSpreadC` (`saturatedLayerM`) feeds only the star
rating's low-cloud cap. The windgram's cloud layers read relative humidity over
a liquid–ice mix
([`effectiveCloudHumidityPercent`](../packages/thermodynamics/src/index.ts)), so
they draw that stratus, and on cold days cloud above the LCL.

## Terrain clearance

Method `native-lift-terrain-clearance-v2` supplies unsupported-valley fallback.
[`clearanceCell`](../packages/forecast/src/clearance-cell.ts) evaluates native
neighbors and weights at each unsupported target cell. Each target cell
requires complete native diagnostics. Every positive-weight neighbor must have
positive convective depth for interpolation. The method interpolates convective-depth
top MSL and buoyancy $B=w_*^3/\mathrm{depth}$, sets local depth to
`max(0, top - DEM)`, and applies `usableLiftDepthM(depth, cbrt(B * depth))`.
Native no-lift columns with positive depth participate. All non-convective or
surface-stable contributors yield no lift; a mixture with convective contributors
is unavailable. Missing DEM or native support remains unavailable. Contributor
support flags are ORed.

Daylight follows the same interval as the parent frame (stars also need the sun up
at valid time; see [Star rating](#star-rating)). A dark cell with valid
terrain and complete native geometric support emits no lift without evaluating
the atmospheric values. Missing terrain or geometric support stays unavailable.
The method returns MSL as DEM elevation plus usable clearance and AGL as that
clearance. Valleys inherit the parent model's convective top and buoyancy
forcing over a deeper local layer. The fine surface's `terrain` metadata records
the DEM datum and surface type. The calculation applies no vertical-datum
transformation.

## Terrain columns

[`preparePackedTerrainColumns`](../packages/forecast/src/terrain-column.ts)
reconstructs an environmental profile at each DEM cell from native donors.
[Method descriptors](../packages/contracts/src/methods.ts) select the configured
isobaric or per-column model-level pressure axis. Surface
excess is evaluated at each native ground: $\delta_i=T_{2m,i}-E_i(h_i)$.
The transferred excess is $\delta_0=\sum_i w_i\delta_i$ using the original
horizontal weights. The solver lifts a parcel from $E(h_f)+\delta_0$.
Surface-state temperature is $T_f=E_\mathrm{surface}(h_f)+\delta_0$.
The workspace's surface-ground diagnostic damps below-ground depth as
$d_\mathrm{eff}=d/(1+2d/b)$ for bridge bound $b$. Hydrostatic pressure uses
mean virtual temperature.

For ground-supported weights $v_i$, relative humidity is interpolated as
$RH_f=\sum_i v_i e_i/e_s(T_i)$. Native vapor pressure $e_i$ uses the corrected
specific humidity from [column-input.ts](../packages/forecast/src/column-input.ts).
Fine vapor pressure is $e_f=RH_f e_s(T_f)$, and specific humidity is
$q_f=\epsilon e_f/[p_f-(1-\epsilon)e_f]$, with $p_f$ and $e_f$ in the same
pressure units. Sensible and latent heat fluxes use the same supported weights.

At height $z$, donor $i$ carries $w_i\tau_i(z)$, normalized among validated
donors, where $\tau_i$ rises linearly from 0 at the bridge bound $h_i-b$ to 1
at its ground $h_i$. Donors therefore enter without a step, and the ceiling
moves continuously with the DEM. The ground-supported weights $v_i$ above are
the same taper at $h_f$. The solver-owned
[workspace](../packages/soaring/src/column.ts) merges atmospheric heights,
native grounds and ten knots across each donor's bridge, so straight spans follow the curved blend. Raw observation and atmospheric-top checks bound this profile.
The explicit ground anchor uses the native Float32 crossing tolerance. A
one-donor, own-ground cell follows the native solve exactly.

When no donor supports the fine ground, valid same-frame terrain clearance
supplies a legacy height estimate. Its local thermodynamic state remains unknown.
Native missing-data errors retain their availability checks.

[TopoSCALE](https://doi.org/10.5194/gmd-7-387-2014) describes height interpolation
of free-atmosphere fields. The [mountain CBL review](https://doi.org/10.3389/feart.2015.00077)
describes regime-dependent terrain relationships. The donor anomaly, support
selection and clearance fallback here are project numerical rules.

[Whole-domain admission](../apps/batch/src/whole-domain/capacity.ts) accounts
for the retained mappings, solver workspace and fallback fields.

## Reconstruction and storage

[`@av/forecast/sampler`](../packages/forecast/src/sampler.ts) checks coverage
membership, snaps coordinates within $10^{-10}$ grid steps, wraps periodic
longitudes, and ignores zero-weight neighbors. No-lift contributors store zero
AGL and surface elevation in MSL. When no-lift weights exceed half the total,
the result uses the public [no-lift values](data.md#layers-and-missing-values).
Otherwise, known contributors interpolate bilinearly using the stored MSL
elevations. If a
contributor is unavailable or outside the domain, the nearest contributing cell
supplies the value and status. Star-rating layers always take the nearest cell;
convergence layers treat no-lift as unevaluated, so a mixed sample takes the
nearest cell.

Tile rendering evaluates four quarter-pixel subsamples in Web Mercator. MSL
rendering retains stored ground elevation for no-lift cells and interpolates it
with usable tops. Public samples retain their no-lift values and status. AGL
no-lift cells and missing inputs remain transparent. Linear lift palettes colour
the mean drawable value and scale alpha by drawable coverage.
Other paths, including rain, average premultiplied RGBA. The renderer encodes
lossless WebP. Render style changes the recipe identity while preserving numeric
packs. [Layer descriptors](../packages/contracts/src/layers.ts) select palettes.
Point samples are stored in 5-byte records (`Float32` value + 1-byte
status/support bitmask defined in [layers.ts](../packages/contracts/src/layers.ts))
arranged in $16 \times 16$ cell blocks with a 1-cell halo ([architecture](architecture.md#build-and-storage)).

## Boundary-layer convergence

[`convergencePass`](../packages/forecast/src/convergence.ts) publishes three
layers on GFS, ICON-EU, ICON, RRFS and the WRF runs:

- `bl-convergence`: the mass-weighted mean vertical velocity over the upper
  three quarters of the deepest model PBL in each 3×3 neighbourhood, with the
  10 m wind's terrain-following w at the ground, less the two parts below.
- `bl-terrain-w`: the part removed, so the two layers sum to the filtered mean.
- `bl-w`: the filtered mean itself, with terrain flow and wave left in. The
  Convergence field's "Terrain and wave" switch draws it in place of
  `bl-convergence`; convergence lines still trace `bl-convergence`.
- `bl-wind-convergence`: $-\nabla\cdot\mathbf{V}_{10}$ with the grid's map
  factors, exact on latitude-longitude, rotated and Lambert grids.

A 3×3 that is shallow (under 300 m), dark, without upward heat flux, or
showery (over 1 mm/h) is not evaluated, and so is a cell whose evaluated
neighbours carry under half the filter's weight on model cells; the domain
edge does not count against it. Missing heat flux at the cell makes it
unavailable. So does missing rain in a convective 3×3, or missing heat flux
in a daylight 3×3 with no known convection, unless a known shower there
already excludes it.

In each column, before any smoothing,
[`unexplainedW`](../packages/soaring/src/convergence.ts) removes the larger
of two same-sign parts from the layer mean, never past zero. The parts are
not summed, because flow forced up a slope continues above the boundary
layer and would count twice. Removing them first matters: a filter applied
before removal averages a narrow line into the wave or slope flow beside it.

1. Flow over terrain: the layer mean of each level's wind dotted with the
   model terrain slope, decayed by $e^{-z_{agl}/H}$ with
   $H = \max(\Delta y, 1.5\ \mathrm{km})$, $\Delta y$ the grid's row spacing.
   Air above a lee slope separates from it, so a plain subtraction would turn
   level or sinking air into lift. $H$ is empirical: on the 1.5 km Southern
   Alps run it gives a regression slope near 1 between the layer mean and
   this estimate.
2. Wave, on grids with rows up to 4.5 km apart: the mean w over 1,000–2,500 m
   above the layer top, weighted from 0 where the mean wind speed in that
   window is 5 m/s or less to 1 at 10 m/s or more, and from 0 where terrain
   relief (highest less lowest cell over the 20 km block and the eight
   around it) is 200 m or less to 1 at 500 m or more. A wave tilts with
   height, so the value used is the strongest of the mean's sign in the cell
   and its eight neighbours. Terrain raises no wave in light wind and plains
   raise none, so a sea-breeze front, a dry line or a light-wind line keeps
   its ascent even when it continues into cumulus above. A wave train that
   runs more than 20–40 km downwind of the relief that raised it stays in
   the map. In stronger wind near relief a line with deep ascent cannot be
   told from wave and is removed with it. Coarser grids resolve no lee wave
   and keep their large-scale ascent. A column whose profile ends under
   1,000 m into the window (the highest ground under a deep boundary layer)
   removes no wave.

The kept part and the whole mean are then Gaussian-filtered over evaluated
cells with $\sigma = \max(\Delta x, 1.5\ \mathrm{km})$, about one cell: a
model resolves nothing narrower, and a wider filter flattens a line (at 6 km
a line with a one-cell Gaussian cross-section on a 1.5 km grid keeps a
quarter of its peak). Where
neighbours of mixed sign leave the filtered kept part opposed to the filtered
mean or larger than it, the mean bounds it, so the map value keeps the
mean's sign and never exceeds it. Wind convergence keeps a 6 km filter.

Sink is treated as lift is: lee and wave sink leave the map and show in
`bl-terrain-w` and in the point text, which states the whole motion.
On flat ground with no wave the layer is the filtered mean. A column whose
layer lacks level winds is unavailable. Resolved convective cells and
streets pass the filter; the map draws a line only around a contour that spans
at least 6 km and three texels of the map data
([`convergenceLines`](../apps/preview/src/features/lift-map/convergence-lines.ts)).

Vertical motion comes from omega on GFS, from DZDT on RRFS, from the WRF
runs' own w, and from ICON-EU's and ICON's half-level `W`, averaged onto full levels.
HRDPS publishes vertical motion on five pressure levels only, too few to
resolve the boundary layer, so it has no convergence layers. The map's colour
scale and the point text's "steady" band follow the grid spacing
([`convergenceTopMps`](../packages/contracts/src/layers.ts)); grids coarser
than 12 km show large-scale ascent and draw no lines.

## Star rating

`star-rating` rates thermal soaring for a paraglider from ½ to 5 stars each
daylight hour. [`rateStarColumn`](../packages/soaring/src/star-rating.ts) and
`finishStarRating` compute it; the anchors and thresholds live in
[`STAR_RATING_ANCHORS` and `STAR_RATING_PARAMETERS`](../packages/soaring/src/parameters.ts).
Each piece below is piecewise-linear between its anchors.

Quality comes from the climb score $c$ (thermal velocity $w^*$) and the height
score $h_s$ (the usable top at 1.2 m/s sink, under the cloud limit, above model
terrain raised, with relief, half way to the ridge reference, where pilots
launch and fly):
$q = (2\min(c, h_s) + \max(c, h_s))/3$, so the weaker of the two leads. Whether
there is usable lift at all is read above model terrain.
Cumulus adds up to ¼ star once that height reaches 1,000 m, and a blue
top takes up to ¼ away. Thermals over 3.6 m/s hold quality down
(`strong-thermals`); in flat terrain the hold starts at 4.2 m/s.

Relief and the ridge reference come from the fine terrain: the 90th and 10th
elevation percentiles within max(10 km, ¾ grid spacing) of the cell. Relief is
their difference; the ridge is the 90th, never below model terrain. Where less
than a quarter of that disc has terrain, the 3×3 model-terrain range and
maximum stand in. Relief weighs mountain rules in from 200 to 400 m.

Caps can only lower quality, and the lowest names the reason:

- Wind, in three bands. Low: the strongest within 500 m of the ground. Near
  the terrain: the strongest from there to 500 m above the ridge, whatever
  the thermal top, with the wind 1,000 m above model terrain weighed in by
  relief. Clear: the strongest from there up to the usable top. Each band
  eases from the launch curve toward a gentler one as $w^*$ rises from 1.5 to
  3 m/s, fully in flat terrain and not at all near mountain ridges. Clear wind
  eases at least halfway, and fully once the usable top is 2,000 m above the
  ridge.
- Gusts: the 10 m gust, less the source window's excess on interval-maximum
  sources (ICON-EU and ICON `VMAX_10M`, the maximum over the interval ending at
  the valid time) and less up to 8 km/h of convective gust, an allowance that
  tapers out between 24 and 36 km/h. From 36 km/h, where a launch mark turns
  off, the stars read the launch's own gust: 1 star at 36 km/h, falling to ½
  star at 40.
- Storms: CAPE scaled by cumulus depth; mixed-layer CAPE counts 1.5 times.
- Spreading: cumulus depth with humidity at the thermal top.
- Low cloud: low-cloud cover and the first near-saturated layer, weighted to
  blue and weak-thermal hours. When both support a cap, the weaker cap also
  applies through strong thermals. Cover from a layer bounded by pressure (ICON's
  CLCL, 800 hPa to the surface; GFS and RRFS keep the same gate) counts only
  where surface pressure is 820 hPa or more; av-wrf's and HRDPS's
  terrain-following cover and the saturated layer always count
  ([`starRatingModel`](../packages/forecast/src/star-rating.ts)).
- Rain: on grids up to 4.5 km apart, the wettest cell within 5 km and the
  adjacent cells, capped harder since rain there sits in cells.
- Missing CAPE, gust, rain or wind caps at 3 stars. A wind band whose wind is
  unknown (a profile that stops inside it) is missing; a band with no depth is
  empty and adds nothing. A cell without lift stays 0 stars with the missing
  wind check.

A hazard makes the hour `hazard` with no stars: rain from 1 mm/h,
storms (deep cumulus, CAPE and rain, or a storm bolt at the cell, see
[Storm bolts](#storm-bolts)), showers, a source gust from 44 km/h, wind
in the low or near bands from 45 km/h (36 km/h at full relief), clear wind up
to the thermal or cloud top from 45 km/h (40 km/h at full relief), or 38 km/h
both in the low band and above it. Each storm or showers cell from the rules
above (a bolt alone seeds nothing) makes every cell within 15 km a
`storm-nearby` hazard and caps cells within 30 km and the adjacent ones at
1 star. A daylight cell without usable lift (`no-thermals`, `cloud-too-low`)
takes the `wind-aloft` hazard of the rated cells within 12 km (the adjacent
ones on coarser grids) that have one, where its own wind would be a hazard at
the height they climb to: the clear-band gale, or the column gale once its low
band has one, at or below their highest thermal or cloud top. So a hole
without lift no longer reads calm where its own wind is a gale below the height
its neighbours climb to; holes more than 12 km from a wind-aloft cell, or with a
profile gap, are left as they are. The test starts 500 m above the
surrounding ridges, so a ridge site without thermals is hatched when a gale
blows 500 m above its ridges, even if the wind at the ridge itself is soarable.

By day, hazards come from whatever inputs exist, so a daylight hour without
thermal or wind inputs is still a hazard on known rain, gust or wind and
otherwise unavailable. Night is 0 stars with factor `night` and no hazards.
Daylight means the sun is up at the start, middle or end of the trailing flux
interval, but stars also need it up at the valid time: when it set inside the
interval (a thin strip on every evening frame, wide on 3-hourly GFS frames from
hour 75), the cell keeps its rain, storm and wind hazards and weather flags and
is otherwise `night`, and it is never a wind hole (before version 9 about 3% of
rated GFS cells on such frames showed stars after sunset, some above 3). The
lift, thermal, convergence and cloud base layers still follow the interval, so
at such an hour they can show climb under a `night` star. A daylight hour without
usable lift above model terrain is 0 stars (`no-thermals` or `cloud-too-low`); any other rated
hour gets at least ½ star. Stars are stored in 0.05 steps rounded down, and
shown as the half star at or below.

`star-rating-reason` holds the factor index from `STAR_FACTORS` in the low 5
bits, the flags storm nearby (1), unstable (2) and wet (4) in bits 5–7, and
from star method v8 the checks in bits 8–11: wind-low (1), gusts (2),
wind-aloft (4), every wind hazard the hour meets, and wind profile missing (8).
Builds before v8 carry no checks, so there 0 means unknown.
Zoomed-out tiles show the second-best star value under each cell, with the
share of hazard cells in the flag bits; a cell that is mostly hazard is drawn
as hazard, and any other share draws the hazard hatch over the cell.

### Missing checks

A check an hour could not make (gust, rain, CAPE or storm level asked for
without a value, or a v8 reason's missing wind profile) shows as the muted
`unchecked` glyph, its tooltip naming the checks ("No gust or rain data"), on
the point card, the map readout of a hatched cell and the Meteogram (a `?` at
the hour's symbol, and in its hover line); never at night, and the storm level
not where a storm hazard already shows
([`uncheckedText`](../packages/client/src/client-assessment.ts)). The launch
mark reads unknown where gust, rain or the storm level is missing; on a build
with the storm level the launch reads no CAPE, which the storm level covers on
wet hours. A daytime route sample whose rain is missing is incomplete.
The model comparison reads no CAPE (the selected hour's day would take a
second request per model), so its glyph never names CAPE and its Stars column
says so in its title.

### Grid edge

[`stormSearchEdge`](../packages/client/src/client-edge.ts) says whether a
point's storm search reaches the edge of its grid: an off-grid or inactive cell
within the ring radius (`stormRingRadiusM`, at least `stormDilationRadiusM`)
plus one cell of the point's nearest cell, measured in that cell's metres per
column and row. On grids up to 4.5 km apart (RRFS, HRDPS and the WRF nests) a
ring's source reads its rain as the wettest cell within `rainRadiusM` (at least
the adjacent cells), so the reach grows by that: 35 km plus a cell. A grid that
wraps longitude (GFS) never ends in x.

Each WRF nest names its forcing model as `checkModel` in
[models.json](../packages/contracts/config/models.json): WRF Caucasus reads
ICON-EU, WRF-NOVA reads RRFS and WRF-NZ Alps reads ICON. A nest's inactive
cells come from its coverage's `output.bin` (the halo counts as inactive),
inlined in [edge-masks.ts](../packages/client/src/edge-masks.ts) and keyed by
coverage id and grid hash; a nest build whose key differs is at its edge
everywhere. `checkPointEdge` reads `check-edge.bin` beside the nest's coverage:
one bit per nest cell where the check model's own nearest point is at its
edge, from the check model's grid and coverage. Gudauri on WRF Caucasus is at
the edge of both (ICON-EU excludes Russia); Tbilisi is clear of both.
`pnpm masks:edge` writes both; a unit test fails on a stale key or bitmap.

Other models read their grid alone, so a storm search cut by a coverage
policy exclusion reads complete. The flying areas within about 60 km of one:

- GFS and ICON-EU, Russia: Georgia's Greater Caucasus (Gudauri, Kazbegi),
  northern Azerbaijan, Finland, Estonia and Latvia along the border, eastern
  Ukraine.
- GFS, China: northern Vietnam (Sa Pa), Nepal (Pokhara), Kyrgyzstan and
  Tajikistan along the Tian Shan and Pamir.
- GFS, Africa outside the listed countries: Morocco–Algeria (Merzouga),
  Kenya–Uganda (Mount Elgon).
- ICON-EU, Africa: Tarifa across the Strait of Gibraltar.

HRDPS excludes only Greenland, which no flying area reaches.

## Storm bolts

Map-data marks a thunderstorm on the rain field at any hour, apart from the star
rating's daytime storm hazard
([`stormBolt`](../packages/soaring/src/star-rating.ts), `STORM_BOLT_PARAMETERS`):
rain from 0.3 mm/h (on grids up to 4.5 km apart, the wettest cell within 5 km, as
the stars read it) with the largest CAPE within 15 km and the adjacent cells,
from 400 J/kg on coarser grids or 600 J/kg on grids up to 4.5 km apart. Each
cell's CAPE is the most-unstable parcel (`capeMostUnstableJkg`, GRIB
`CAPE:255-0 mb above ground`) where the model has it (GFS, RRFS), else the
declared parcel times its factor (ICON, ICON-EU, HRDPS, av-wrf, or a masked
cell). The CAPE Field and the stars keep the declared parcel.

Scored against GOES-19 GLM lightning (a flash within 20 km and 30 minutes of
the valid time) over US land east of 105° W in summer 2026, at 8 valid hours a
day (UTC 00+03 dusk, 06+09 night, 12+15 morning, 18+21 afternoon); critical
success index:

| Leads 6–12 h | dusk | night | morning | afternoon |
|---|---|---|---|---|
| GFS (344 times), surface → most-unstable | .130 → .145 | .084 → .134 | .079 → .112 | .150 → .150 |
| GFS rain alone | .154 | .122 | .098 | .140 |
| RRFS (150 times), surface → most-unstable | .120 → .142 | .074 → .123 | .057 → .100 | .165 → .175 |
| RRFS rain alone | .145 | .122 | .092 | .161 |

About four bolts in five have no flash nearby, and bolts find about one
lightning area in three. Most-unstable gains are significant in every class but
the GFS afternoon (GFS night +.050, RRFS +.049; 95 % intervals from resampled
days [.035, .065] and [.034, .064]). RRFS bolts tie rain
alone at dusk and night with lower bias (night 1.91 against 2.67) and beat it in
the morning and afternoon. At leads 27–48 h (00Z runs, 15–31 August) every rule
scores lower and most-unstable still gains at dusk, night and morning (night:
GFS +.034, RRFS +.033), but bolts of both models then score no better than
rain alone outside the afternoon. GFS over South American land (35° S–5° N, 14 days from
28 November) gains at night too (.059 → .087). Most-unstable CAPE adds
bolts at night and in the morning (bias GFS 0.81 → 1.42 and 1.27 → 1.70, RRFS
1.32 → 1.91 and 1.86 → 2.63); morning rain alone runs at bias 3–4. Only leads 6–12 h
and 27–48 h were scored; ICON, ICON-EU, HRDPS and av-wrf are not scored, nor any other season or region
(the western US included). Grids finer than RRFS's 3 km look for CAPE over more cells within 15 km, so the CAPE
gate is looser there. The flash window overlaps half of the trailing rain hour. The RRFS threshold is a bias
choice: 400 J/kg scores .003–.005 higher outside the afternoon at both lead ranges, and 600 J/kg draws about 9 %
fewer bolts (all-hours bias 1.50 against 1.64).

On RRFS a bolt is level 3 where the model's lightning threat (`lightningThreat`,
`LTNG`, UPP LTG3, the hourly maximum) reaches 0.005 within 5 km and the adjacent
cells: any value the model reports, since it packs LTNG in steps of 0.01. Other
models read no lightning field and stop at level 2. Level 3 marks the bolts
more likely to have lightning. Hit rate (a flash
within 20 km and 30 minutes) over the same RRFS times:

| Leads | level 3 | other bolts | gain [95 %] | level-3 share of bolts | lightning areas caught |
|---|---|---|---|---|---|
| 6–12 h | .34 | .16 | +.18 [.16, .21] | 26 % | 14 % |
| 27–48 h | .23 | .13 | +.10 [.08, .13] | 23 % | 8 % |

At 6–12 h level 3 gains most at night (.38 against .10) and least in the
afternoon (+.09); the base rate is .037. At 27–48 h it still gains at dusk, night
and morning (night +.18 [.09, .25], morning +.07 [.01, .13]) but not in the
afternoon (+.03 [−.01, .06]). Only 13 August to 1 September at those two lead
ranges was scored. UPP labels LTG3 dimensionless,
and the smallest positive value seen in the scored hours is 0.02.

The preview draws them on the rain layer, level 3 first, then wettest, one per
64 px of the map: an 18 px yellow bolt, or at level 3 a 24 px yellow diamond with
a dark bolt inside (key: Storm, model lightning; RRFS only). A bolt marks
storm-capable rain, so lightning is possible at any bolt and a bare bolt never
means no lightning; a diamond marks where the model's lightning field also
fires. Bolts keep three quarters of the larger of 64 px and a ground
floor apart: two grid lengths (12 km at least) out to zoom 8, then 14 km (or the
zoomed-out floor when smaller). Zooming in only adds bolts. A bolt marks a
storm-flagged model cell, not a strike, so a screen smaller than the floor
(from about zoom 11) may show none. A native cell needs 0.15 mm/h of its own. The CAPE Field (in ⋯) is the published
CAPE in J/kg: surface CAPE falls at night, and high CAPE under a cap does not
storm.

The samples layer `storm-level` (method `native-storm-level-v1`, sampled at the
nearest cell) publishes the same level for every cell at every forecast hour,
past the map frames too: 0, 2 or 3, unavailable where rain is missing or where
rain enough for a bolt has no CAPE within reach. GFS frames from 75 h are
3-hourly means, at leads nobody scored. The point views read it through one
hour record, [`assessHour`](../packages/client/src/client-assessment.ts), which
also turns the storm flag on a rated cell into a `storm-ring` hazard:

- the point card says "Storm", or "Storm, model lightning" at level 3, once: in
  place of a storm factor's word, or else after the hazard, standing for the
  storm-nearby and rain flags; a ring hour shows the storm glyph beside its
  capped stars, and an unavailable level shows the `unchecked` glyph;
- the Meteogram draws its storm symbol for either level or a storm factor;
- the Windgram draws a small bolt in its top sky strip on each daylight hour
  with either level, and the Sounding draws it in its plot's top-left corner;
  the Sounding's storm CAPE shading keeps its cumulus rule, since the column at
  a storm hour is often already rain-cooled;
- launch marks ring red at either level, where the build publishes it;
- the map readout names the rain texel under the pointer, `≈ Storm` on a coarse
  level, whose texel holds its block's strongest storm.

A point is its own cell, while the map thins bolts, so a point can read Storm
with no bolt drawn on it. By day a bolt is the cell's star `storm` hazard; the
star rating's own storm rule can also stand where no bolt is. Bolts do not seed
the 15 and 30 km storm rings: the bolt rule is unscored on ICON, HRDPS and
av-wrf and in winter, and over-forecasts mornings.

## Cloud base

Map-data's surface-LCL field carries a cloud tier for the Cloud base Field
([`cloudBaseBits`](../packages/forecast/src/native-fields.ts), constants beside
`CLOUD_TIER_SHIFT` in the [wind contract](../packages/contracts/src/wind-data.ts)).
The base is the surface LCL the point card, Windgram and route already use; the
tier reads the same column diagnostics:

- cumulus: the column's cumulus bit; spreads out: cumulus that overdevelops;
- maybe: no cumulus, but daylight thermals within 200 m of the base;
- blue: everything else, including overdeveloped columns without cumulus, whose
  base sits above the thermals.

A hilltop bit marks a daylight land cell (model terrain above 1 m) with
thermals whose base is below the [ridge reference](#star-rating) plus 400 m,
where that ridge stands at least 300 m above the model ground; summits above
the ridge reference are not counted. Coarser cells keep the mark from any one
cell up to 64 native cells, then from a quarter of them, and count as land
wherever they keep it.

Checked against 220 random US airports (NOAA ISD, July 2025, GFS 12Z runs valid
18Z and 21Z, dry reports, lowest layer FEW or SCT below 12,000 ft): on cumulus
cells the GFS base runs high, median bias +242 m and median miss 378 m, with 39%
off by more than 500 m. The error grows with the base height above ground: about
−120 m below 1 km, +220 m at 1–2 km and +730 m at 2–3 km, where part of the
error is the ceilometer missing bases above 12,000 ft. Bases more than 3.65 km
above ground were not checked. The cause is the model's 2 m air, 1.7 °C too dry.
Cloud was seen in 33% of blue, 50% of maybe, 57% of cumulus and 73% of
spreads-out reports: cumulus may not form where the tier says it can. Skill is
worst in the dry West (probability of detection 0.24). One model, one month, one
country; other models and seasons are not checked.

The preview's Cloud base Field (in ⋯) draws cumulus in five bands of base
height, maybe at a lighter alpha, spreads out as a sparse stipple and the
hilltop bit as a grey hatch over drawn cloud, with lines every 500 m
(1,500 ft) on cumulus only
([`prepareCloudPlanes`](../apps/preview/src/features/lift-map/cloud-base-prep.ts)).

## Algorithm sources

The solar, thermodynamic, and dry-lift equations are adapted from Windgrams
([provenance.json](../packages/forecast/provenance.json)). Source-data and
third-party licenses are in [THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt).
