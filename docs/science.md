# Science and sampling

[`@av/soaring`](../packages/soaring/README.md) and
[`@av/thermodynamics`](../packages/thermodynamics/README.md) solve dry thermal
lift for a single atmospheric column. [`@av/forecast`](../packages/forecast/README.md)
runs the solver across grids, gates daylight via
[`@av/solar`](../packages/solar/README.md), and interpolates tiles and point
queries. Output units and statuses live in [data](data.md). Display rules here
describe v1 ([apps/preview](../apps/preview/README.md)); v2 draws from
[sky/rules.ts](../packages/sky/src/rules.ts) and
[tokens/scales.ts](../packages/tokens/src/scales.ts).

## Input fields

[models.json](../packages/contracts/config/models.json) selects source grids,
fields, levels, and intervals:

- **Isobaric**: GFS and RRFS ([indexed-grib](../apps/batch/src/indexed-grib/README.md)),
  HRDPS ([split-grib](../apps/batch/src/split-grib/README.md)).
- **Model levels**: ICON-EU, ICON and ICON-CH1/CH2 ([split-grib](../apps/batch/src/split-grib/README.md);
  full-level heights average adjacent half levels, bottom half level matches
  terrain; ICON-CH keeps every other level from 28 to 52, then 54, 56-74, 76, 77, 79 and 80
  (about 10 m above ground to at least 7.1 km MSL and 3.3 km above ground)
  inside the 37-level wind cap) and the WRF domains
  ([wrf-zarr](../apps/batch/src/wrf-zarr/README.md)).
- **ICON and ICON-CH derivations**: 2 m specific humidity converts from `TD_2M` and surface
  pressure; boundary-layer depth interpolates where bulk Richardson number
  (referenced to lowest-level $\theta_v$) first reaches `0.25`
  ([Seidel et al. 2012](https://doi.org/10.1029/2012JD018143)), capping at the
  top retained level.
- **Normalization**: $r = q / (1 - q)$; below-ground levels are screened;
  missing pressure marks a level invalid. [inputs.ts](../packages/forecast/src/inputs.ts)
  pairs each `Float32Array` with a `Uint8Array` missingness mask.
- **Daylight**: the [configured models](reference.md#configured-models) retain
  all hours. Lift needs solar elevation above the [horizon](../packages/solar/src/parameters.ts)
  at any of the [interval samples](../packages/forecast/src/daylight.ts)
  (start, midpoint, valid time). Dark lift cells with valid ground emit
  `STATUS_NO_LIFT`. [Stars](#hazards-cautions-night-and-bit-encoding) also require
  daylight at valid time.

## Statistical windows

[indexed-grib/intervals.ts](../apps/batch/src/indexed-grib/intervals.ts) and
[split-grib/acquire.ts](../apps/batch/src/split-grib/acquire.ts) verify GRIB2
windows and recover trailing intervals via
[`@av/forecast/intervals`](../packages/forecast/src/intervals.ts):

- Two means sharing start $a$ yield trailing `[t1, t2]` mean
  $\frac{(t_2 - a)\,\overline{X}_{[a,t_2]} - (t_1 - a)\,\overline{X}_{[a,t_1]}}{t_2 - t_1}$.
- **GFS**: recovers fluxes and precipitation from configured reset windows,
  hourly through 72 h and three-hourly for the [outlook](data.md#time-and-retention).
- **RRFS**: reads preceding-hour mean `SHTFL`/`LHTFL` and accumulated `APCP`
  directly ([NOAA inventory](https://www.nco.ncep.noaa.gov/pmb/products/rrfs/rrfs.t06z.2dfld.3km.f004.conus.grib2.shtml)).
- **ICON-EU / ICON / ICON-CH**: differences consecutive run-averaged (`0..h`) downward
  `ASHFL_S`/`ALHFL_S` and negates (`f001` negates `0..1h` directly).
- **HRDPS**: `SHTFL_Sfc` and `LHTFL_Sfc` are valid-time upward snapshots
  (descriptors mark `valid-time` support); `APCP-Accum1h_Sfc` is preceding-hour
  accumulation.
- **WRF**: [provider.ts](../apps/batch/src/wrf-zarr/provider.ts) averages
  fluxes and precipitation rates over each output interval. Any missing
  contributor marks that interval missing.
- Small negative precipitation residuals within GRIB packing error clamp to `0`;
  larger negatives become `unavailable`. Lift pairs trailing fluxes (HRDPS:
  valid-time snapshot) with the valid-time temperature profile.

## RRFS

RRFS runs [NOAA's CONUS Lambert output](https://www.nco.ncep.noaa.gov/pmb/products/rrfs/)
through the shared indexed adapter and terrain-column solver.

## Lift depth and usable top

`dry-lenschow-1p2-v2` (isobaric) and `dry-lenschow-1p2-model-levels-v2` (model
levels) lift a dry parcel at `dryLapseRateKperM = 0.0098 K/m`
([`@av/thermodynamics/constants`](../packages/thermodynamics/src/constants.ts)):

- Profiles require ascending heights above ground with gaps $\le 1,000\text{ m}$.
- Parcel excess within [Float32 rounding tolerance](../packages/soaring/src/column.ts)
  counts as neutral. After a resolved level, the first negative excess beyond
  that tolerance gives an interpolated crossing (`SUPPORT_PARCEL_CROSSING`).
  Otherwise depth caps at the top level (`SUPPORT_PROFILE_TOP`).
- If the first level is already negative, environmental temperature extrapolates
  to ground using the first two levels' lapse rate clamped to `[0, 0.0098 K/m]`
  (or dry lapse rate for one level). Nonpositive surface excess yields zero
  depth. Screening levels at model ground can jump at exact level heights.
- Deardorff $w_*$ scales the Lenschow updraft profile in
  [`@av/soaring/velocity`](../packages/soaring/src/velocity.ts); the upper
  crossing with `sinkRateMps` (`1.2 m/s` in
  [`@av/soaring/parameters`](../packages/soaring/src/parameters.ts)) sets usable
  depth ([column.ts](../packages/soaring/src/column.ts)).

### Native column diagnostics and cloud limits

[native.ts](../packages/soaring/src/native.ts) feeds `thermal-top-msl`,
`thermal-velocity`, cloud regime, and star ratings (requiring
`minimumThermalLevels` above `minimumLevelAglM`; missing surface pressure fills
hydrostatically):

- If the first level is negative while surface flux is convective, depth falls
  back to model PBL capped at that level (`model-pbl-fallback`), else shallow
  heat-flux excess (`heat-flux-fallback`).
- The cloud-limited top caps at surface LCL. The dry top uses the sink
  threshold alone. The first level within `nearSaturationSpreadC`
  over liquid water (`saturatedLayerM`) feeds the star rating's low-cloud cap;
  Windgram cloud decks use liquid–ice relative humidity
  ([`effectiveCloudHumidityPercent`](../packages/thermodynamics/src/index.ts)).

## Terrain clearance

`native-lift-terrain-clearance-v3` ([clearance-cell.ts](../packages/forecast/src/clearance-cell.ts))
supplies fallback lift for unsupported valleys:

- Requires complete native diagnostics and DEM. When all positive-weight
  neighbors are `STATUS_VALID`, interpolates convective-depth top MSL and
  buoyancy $B = w_*^3 / \mathrm{depth}$, sets local depth to
  `max(0, top - DEM)`, and computes `usableLiftDepthM(depth, cbrt(B * depth))`.
- All no-lift contributors yield `0 m` AGL; mixed valid/no-lift or missing
  DEM or donor levels yields `unavailable`. Cloud support comes from the
  highest-weight donor. Other support flags OR across contributors.
- Dark cells with valid DEM and native geometry emit `no-lift`. Heights stay in
  each dataset's datum (EGM2008 / model datum).

## Terrain columns

[`preparePackedTerrainColumns`](../packages/forecast/src/terrain-column.ts)
reconstructs an environmental profile at each DEM cell from native donors
([methods.ts](../packages/contracts/src/methods.ts)):

- **Surface excess**: $\delta_i = T_{2m,i} - E_i(h_i)$ transfers with horizontal
  weights as $\delta_0 = \sum_i w_i \delta_i$. Parcel starts at
  $E(h_f) + \delta_0$; surface temperature is
  $T_f = E_\mathrm{surface}(h_f) + \delta_0$ with damped below-ground depth
  $d_\mathrm{eff} = d / (1 + 2d/b)$ for bridge bound $b$. Hydrostatic pressure
  uses mean virtual temperature.
- **Height weights**: donor $i$ carries $w_i \tau_i(z)$ normalized over
  validated donors, where $\tau_i$ tapers linearly from `0` at $h_i - b$ to `1`
  at $h_i$, keeping ceilings continuous with the DEM.
- **Ground humidity & fluxes**: ground-supported weights $v_i$ apply the same
  taper at $h_f$ to heat fluxes and relative humidity
  $RH_f = \sum_i v_i e_i / e_s(T_i)$ (corrected $q$ from
  [column-input.ts](../packages/forecast/src/column-input.ts)), giving
  $e_f = RH_f e_s(T_f)$ and $q_f = \epsilon e_f / [p_f - (1 - \epsilon) e_f]$.
  [Coastal GFS sample](research/gfs-coast.md) measures land and water contributions.
- **Profile merge**: [column.ts](../packages/soaring/src/column.ts) merges
  atmospheric heights, native grounds, and 10 bridge knots per donor. A
  single-donor own-ground cell matches the native solve; unsupported ground
  cells fall back to same-frame terrain clearance.
- Background: [TopoSCALE](https://doi.org/10.5194/gmd-7-387-2014) and
  [mountain CBL review](https://doi.org/10.3389/feart.2015.00077). Memory
  accounting lives in [whole-domain/capacity.ts](../apps/batch/src/whole-domain/capacity.ts).

## Reconstruction and storage

- **Sampling** ([sample-reduction.ts](../packages/contracts/src/sample-reduction.ts)):
  snaps coordinates within $10^{-10}$ grid steps, wraps periodic longitudes, and
  ignores zero-weight neighbors. When no-lift weights exceed 50%, returns public
  [no-lift values](data.md#layers-and-missing-values); otherwise interpolates
  bilinearly using stored MSL ground for no-lift contributors. Any
  unavailable/outside contributor falls back to the nearest cell.
  [Wind](../packages/forecast/src/wind.ts) renormalizes across valid
  above-ground donors near steep terrain. Stars,
  their reason and storm level take the nearest cell. Convergence also takes
  the nearest cell if any contributor is unevaluated.
- **Storage**: 5-byte cell records (`Float32` + 1-byte
  status/support flags from [layers.ts](../packages/contracts/src/layers.ts)) in
  $16 \times 16$ blocks with 1-cell halo
  ([architecture](architecture.md#build-and-storage)). New builds use
  [numeric map data](data.md#numeric-wind-map-data).

## Ridge lift

[Ridge](research/ridge-lift.md#method) projects the forecast 50 m AGL wind
onto the pinned terrain response, averages along a sustained rising face,
scales by regional ruggedness and subtracts
straight-flight sink. The [lee sweep](../apps/preview/src/features/ridge/ridge-lee.ts)
integrates local descent and stops each wake where rising terrain meets it.
[Field checks](research/ridge-lift.md#client-v3-checks) cover the launch and
sheltered faces. [Client v5](research/ridge-lift.md#client-v5-check) doubles
close-up response resolution and keeps the original sweep.

## Boundary-layer convergence

[`convergencePass`](../packages/forecast/src/convergence.ts) publishes four
layers on GFS, ICON-EU, ICON, ICON-CH1/CH2, RRFS, and WRF (HRDPS has only 5 pressure levels of
vertical motion, so it omits convergence):

- `bl-convergence`: mass-weighted mean $w$ over the upper 3/4 of the deepest
  model PBL in each 3×3 neighborhood (with 10 m terrain-following $w$ at ground),
  minus terrain flow and wave below.
- `bl-terrain-w`: the removed terrain/wave part (`bl-convergence + bl-terrain-w = bl-w`).
- `bl-w`: filtered mean $w$ with terrain flow and wave included (drawn when the
  "Terrain and wave" switch is on).
- `bl-wind-convergence`: $-\nabla \cdot \mathbf{V}_{10}$ with exact grid map
  factors (Gaussian filter, $\sigma = \max(\Delta x, 6\ \mathrm{km})$).

### Filtering and terrain/wave removal

- **Exclusion**: 3×3 blocks that are shallow (< 300 m), dark, non-convective, or
  showery (> 1 mm/h) are skipped, as are cells with < 50% evaluated neighbor
  weight. Missing required heat flux, rain, or level winds yield `unavailable`.
- **Pre-filter removal** ([convergence.ts](../packages/soaring/src/convergence.ts)
  `unexplainedW`): subtracts the larger of two same-sign terms per column
  (clamped at zero) before smoothing:
  1. **Terrain flow**: layer mean of $\mathbf{V} \cdot \nabla h$ decayed by
     $e^{-z_{agl}/H}$ with $H = \max(\Delta y, 1.5\ \mathrm{km})$.
  2. **Wave** (grids $\le 4.5\ \mathrm{km}$): strongest same-sign mean $w$ over
     1,000–2,500 m above layer top in the 3×3 neighborhood, ramped 0→1 across
     wind 5–10 m/s and terrain relief 200–500 m over a 3×3 neighbourhood of
     [roughly 20 km blocks](research/convergence-relief.md).
- **Smoothing & lines**: Gaussian filter with $\sigma = \max(\Delta x, 1.5\ \mathrm{km})$,
  bounded by `bl-w` so sign never flips. Colour scales follow grid spacing
  ([`convergenceTopMps`](../packages/contracts/src/layers.ts)); grids > 12 km
  omit contour lines. Preview draws lines spanning >= 6 km and >= 3 texels
  ([`convergenceLines`](../packages/client/src/client-convergence-lines.ts)).
- **Vertical velocity.** GFS supplies $\omega$ in Pa/s. [WRF](../apps/batch/src/wrf-zarr/provider.ts)
  supplies the hydrostatic proxy $-\rho g w$ in Pa/s. The GRIB adapters convert
  RRFS `DZDT` and averaged ICON-EU / ICON / ICON-CH half-level `W` to $\omega$.

## Star rating

`star-rating` scores paraglider thermal soaring from ½ to 5 stars per daylight
hour ([`rateStarColumn`](../packages/soaring/src/star-rating.ts),
[`STAR_RATING_ANCHORS` / `STAR_RATING_PARAMETERS`](../packages/soaring/src/parameters.ts)).
Values store in 0.05 steps rounded down and display at the half-star at or below.

### Base quality and relief

- Quality blends climb score $c$ ($w_*$) and height score $h_s$ (usable top
  under cloud limit above terrain raised halfway to the ridge reference):
  $q = (2\min(c, h_s) + \max(c, h_s)) / 3$.
- Cumulus adds up to +¼★, ramping in as the height behind $h_s$ rises from 600
  to 1,000 m; blue tops subtract up to ¼★. Strong thermals cap quality above
  3.6 m/s (4.2 m/s flat).
- **Relief & ridge**: 90th minus 10th fine-DEM percentiles over every cell
  within $\max(10\ \mathrm{km}, \tfrac{3}{4}\sqrt{\Delta x\,\Delta y})$.
  The [terrain reference](../packages/forecast/src/terrain-reference.ts)
  falls back to 3×3 model terrain below 25% valid coverage. Mountain rules
  ramp in across 200–400 m relief.

### Caps (lowest names the limiting factor)

- **Wind** (v14 interpolates vector components at endpoints and interior levels;
  v19 bounds wind bands to flyable height and softens upper-air cautions):
  - Bands: **low** (0–500 m AGL), **near** (500 m AGL to
    $\min(\text{ridge} + 500\ \mathrm{m}, \max(\text{usableTop}, \text{ridge} + 300\ \mathrm{m}))$,
    excluding the 1,000 m crest check above that ceiling), and **clear** (above
    near to usable top).
  - Easing: relaxes as $w_*$ rises 1.5–3 m/s (full in flat terrain, none near
    mountain ridges; clear wind eases at least halfway, and fully once usable
    top reaches 2,000 m above ridge).
- **Gusts**: 10 m gust minus interval-max excess (ICON `VMAX_10M`) and up to
  8 km/h convective allowance; both taper out linearly over 24–36 km/h on raw
  gust. From 36 km/h (`>= 36`), reads raw launch gust (1★ at 36 km/h, ½★
  caution from 40 km/h, hard hazard from 50 km/h).
- **Storms & spreading**: CAPE scaled by thermal top above the surface LCL
  (`CAPE_ML` × 1.5); spreading uses thermal top above the mixed-layer LCL and
  thermal-top RH.
- **Low cloud**: low-cloud cover and `saturatedLayerM` weighted to blue/weak
  hours (when corroborated, also caps strong thermals; fixed-pressure `LCDC`
  ramps out over 50 hPa to 642 hPa in
  [`lowCloudBandTop`](../packages/contracts/src/layers.ts),
  [`starRatingModel`](../packages/forecast/src/star-rating.ts)). Bit 12
  (`STAR_CHECK_LOW_CLOUD`, v15/v18) flags decks below
  $\min(\text{usableLiftTop}, \text{terrain} + 1{,}500\ \mathrm{m})$ — trimmed
  to $\text{surfaceLclM} - 150\ \mathrm{m}$ on soarable cumulus days
  ($\text{top} \neq \text{null}$, $\text{cuPot} \ge 0$) when
  $\text{surfaceLclM}$ is at least $500\ \mathrm{m}$ above the height
  reference and at least $150\ \mathrm{m}$ above `ridgeM` — with corroborated
  low cover $\ge 75\%$ or, when low cover is unconfirmed (HRDPS, or GFS/RRFS
  with surface pressure at or below 642 hPa), total cover $\ge 85\%$ and
  $\ge 2$ consecutive near-saturated levels (or depth
  $\ge 150\ \mathrm{m}$).
- **Rain**: on grids $\le 4.5\ \mathrm{km}$, uses wettest cell within 5 km +
  adjacent cells.
- **Missing inputs**: missing CAPE, gust, rain, or incomplete wind profile caps
  at 3★ while keeping observed wind hazards.

### Hazards, cautions, night, and bit encoding

- **Cautions (v19)** (valid status, ½★ cap on rated hours or 0★ on no-lift
  hours, carrying `STAR_CHECK_WIND_*` bits surfaced as `HourAssessment.cautions`):
  - Source gust 40–49.9 km/h (with client gust caution from 36 km/h launch-off).
  - Ordinary band exceedances below the hard limits: low/near >= 45 km/h
    (36 km/h full relief), clear >= 45 km/h (40 km/h full relief), or >= 38 km/h
    in both low and upper bands.
  - Severe wind (50–59.9 km/h, or paired 45–49.9 km/h low + upper wind) when
    the wind profile is complete and either:
    1. *Shielded below a capping inversion*: a dynamically stable modelled
       inversion ($\Delta T \ge 1\ ^\circ\mathrm{C}$ with gradient
       $\ge 0.2\ ^\circ\mathrm{C}/100\ \mathrm{m}$, dry bulk Richardson number
       $\mathrm{Ri}_b = \frac{g}{273.15 + T_{\text{base}}}\frac{(\Delta T + 0.0098\,\Delta z)\,\Delta z}{|\Delta\mathbf{v}|^2} \ge 0.25$
       from the inversion base to the lid and to every level up to
       $\max(\text{terrain} + 500\ \mathrm{m}, \text{nearCeiling})$, lid
       $\ge \max(\text{terrain} + 200\ \mathrm{m}, \text{ridge})$ and strictly
       below that ceiling) holds usable lift at or below the lid, with wind
       below the gale threshold from ground through the lid (softening low,
       near-ridge, and paired column gales).
    2. *High-altitude clear-band wind*: clear-band wind first reaches
       `lowWindHazardKmh` (50 km/h) at or above
       $\max(\text{terrain} + 1{,}000\ \mathrm{m}, \text{ridge} + 1{,}000\ \mathrm{m})$.
- **Hard hazards (v19)** (hatched, stored as 0★, `null` in point samples):
  - Rain >= 1 mm/h, showers, or storms (deep Cu + CAPE + rain, or
    [storm bolt](#storm-bolts), including dry RRFS lightning from v17).
  - Source gust >= 50 km/h (`gustHazardKmh`; 44 km/h on retained v18 builds).
  - Sustained 10 m wind >= 38 km/h, unshielded low/near/lower-clear wind >=
    50 km/h (`lowWindHazardKmh`), unshielded paired low + upper wind >= 45 km/h,
    any triggered band >= 60 km/h (`extremeAloftKmh`), or any triggered wind
    check on an incomplete wind profile.
- **Spatial propagation**: storm/shower cells (excluding bolt-only cells) mark
  `storm-nearby` within 15 km and cap at 1★ within 30 km (30 km includes the
  eight adjacent cells; 15 km stays strict). v19 removes neighbour `wind-aloft`
  propagation into no-lift columns.
- **Night**: dark hours keep rain, storm and wind hazards. Other dark hours
  score 0★ (`night`).
- **`star-rating-reason` bitfield**: owned by
  [star-rating.ts](../packages/soaring/src/star-rating.ts) (`STAR_FACTORS`
  index, storm/unstable/wet flags, wind/gust checks from v8 — encoding caution
  triggers on `valid` hours and hard wind/gust triggers on `hazard` hours in
  v19 — low-cloud deck bit 12 from v13/v15, 15 km boundary-incomplete bit 13
  and hazard-input-missing bit 14 from v15). Zoomed-out tiles show the
  second-best star value with hazard share in flag bits.

## Storm bolts

[`stormBolt`](../packages/soaring/src/star-rating.ts) and
[`dryLightningBolt`](../packages/soaring/src/star-rating.ts)
(`STORM_BOLT_PARAMETERS`) mark thunderstorm and dry-lightning cells at any hour.
The [neighbourhood pass](../packages/forecast/src/star-rating.ts) includes
adjacent cells even outside each search radius. On grids up to 4.5 km, both
wet and dry tests require local rain data and use the maximum within 5 km
plus adjacent cells. All levels use `capeMostUnstableJkg` where available,
otherwise declared parcel CAPE × its factor.

- **Level 1 (dry lightning, RRFS only, v2)**: rain < 0.3 mm/h, `lightningThreat`
  (`LTNG`, UPP LTG3) >= 0.015 (passing packed 0.02, filtering 0.01 anvil-tail
  noise) within 5 km, and max CAPE within 15 km >= 400 J/kg.
- **Level 2**: rain >= 0.3 mm/h and max CAPE within 15 km >= 400 J/kg
  (600 J/kg on grids $\le 4.5\ \mathrm{km}$).
- **Level 3 (RRFS only)**: level 2 plus `lightningThreat` (`LTNG`, UPP LTG3)
  >= 0.005 within 5 km.
- **Delivery & display**: published in `precip-rate` map-data flags and the
  `storm-level` sample layer (`native-storm-level-v2`). Pyramid aggregation uses
  `Math.max` (`0 < 1 < 2 < 3`). Preview thins bolts to one per 64 px (level 3
  yellow diamond first, then level 2, then level 1, then wettest; ground
  spacing scales with the larger of 12 km and two grid lengths, capped at 14 km
  from zoom 9; native wet cells require >= 0.15 mm/h while level 1 renders
  dry). Point views read `storm-level` via
  [`assessHour`](../packages/client/src/client-assessment.ts) (point card,
  Meteogram, Windgram sky strip, Sounding,
  [launch markers](../apps/preview/src/features/sites/README.md#launch-wind-fit)
  and map readout).

### GOES-19 GLM validation (summer 2026, US east of 105° W)

Flash within 20 km and 30 min; critical success index (leads 6–12 h):

| Leads 6–12 h | dusk | night | morning | afternoon |
|---|---|---|---|---|
| GFS (344 times), surface → most-unstable | .130 → .145 | .084 → .134 | .079 → .112 | .150 → .150 |
| GFS rain alone | .154 | .122 | .098 | .140 |
| RRFS (150 times), surface → most-unstable | .120 → .142 | .074 → .123 | .057 → .100 | .165 → .175 |
| RRFS rain alone | .145 | .122 | .092 | .161 |

RRFS level-3 hit rate (13 Aug – 1 Sep 2026):

| Leads | level 3 | other bolts | gain [95 %] | level-3 share of bolts | lightning areas caught |
|---|---|---|---|---|---|
| 6–12 h | .34 | .16 | +.18 [.16, .21] | 26 % | 14 % |
| 27–48 h | .23 | .13 | +.10 [.08, .13] | 23 % | 8 % |

Summary: ~1 in 5 bolts has a flash nearby and bolts catch ~1 in 3 lightning
areas. Most-unstable CAPE improves dusk/night/morning CSI significantly at
6–12 h and 27–48 h (and GFS South America nights `.059 → .087`). ICON, HRDPS,
av-wrf, winter, and western US remain unscored.

## Glide reach

[`solveGlide`](../apps/preview/src/features/glide/glide-model.ts) paints the
cells a wing reaches from a launch; [`tracePin`](../apps/preview/src/features/glide/glide-view.ts)
checks the track to a pinned arrival against the full DEM.

- **Sink**: airspeed / glide ratio + extra sink, uniform along the track. In
  Forecast mode the wind triangle sets ground speed; no lift or lee sink.
- **Defaults**: 8:1 at 36 km/h, extra sink 0 m/s,
  Min arrival 0 m, start 10 m above the launch cell.
- **Clearance above terrain**: every cell flown over keeps
  `clearanceM = min(max(50 m, Min arrival), 0.5 × height lost since launch)`.
  At 8:1 in still air, a 19 % downslope maintains the initial clearance margin
  through the ramp. Min arrival judges the arrival cell alone, so Min arrival
  0–49 m paints arrivals below 50 m. The trace keeps the same clearance except
  over its last grid step; within the ramp it allows one grid step of
  still-air loss, the resolution the solver checks at.
- **Hour cells**: each hour shows the launch's own hour judgement
  ([`hourMarks`](../apps/preview/src/features/point/hazard-items.ts), as on
  the point card): a hazard hour is solid, a storm hour cross-hatched, and
  neither shows a reach colour; an unchecked hour dims its reach colour.

The ramp comparison used 10 launches, a 12 km grid, still air and 0.5 m/s
extra sink (5.7:1). A ramp of 1 × height lost keeps under half the 2 km fan
of gentle launches at Min arrival 0 (Bell Hill 0.07 km² against 0.20 km² at
0.5) and empties Coronet Peak's fan at 100 m. A ramp of 0.5 keeps 83–95 %
of the zero-clearance fan at Forclaz, Planpraz, Niesen and Coronet Peak,
and 45 % at Mystic. At Min arrival 100 m the gentle
downs launches measured (Dunstable, Combe Gibbet, Milk Hill, Bell Hill,
Devil's Dyke) paint nothing, with or without the clearance.

## XC reach

[`@av/xc`](../packages/xc/README.md) estimates how far a wing flies from each
land cell for each daylight start hour. The [XC file](operations.md#xc-file)
stores Open and Closed reach; `/route-estimate` suggests tasks from one launch.
Both read the same [lattice](../packages/xc/src/lattice.ts), pooled to about
6 km on finer grids. Hazards take the worst value and crests the highest ground
in each cell; on multi-column pooled grids (`xcStride > 1`), lift height and
cumulus LCL pair with the highest-terrain column in the footprint while low-cloud
clearance takes the minimum same-column `LCL - crest` across cumulus columns
(or across all valid columns when no cumulus pixel is present; thermal velocity
stays coarse-mean pooled).

- **Climb**: 0.72 × peak net climb below cloud base, ramping from zero at 200 m
  of working height above the crest to full at 750 m, × 0.62 where cumulus
  spreads out.
- **Wind**: the 500 m AGL wind, averaged with the top-of-lift wind where lift
  reaches 650 m AGL (or 650 m above center terrain on multi-column pooled
  `xcStride > 1` cells with valid static terrain).
- **Speed** ([polar.ts](../packages/xc/src/polar.ts)):
  $V = V_g\,c / (c + s_g)$ for climb $c$. Glide speed $V_g$ and sink $s_g$ rise
  from trim at 1.1 m/s of climb to 65 % of the way to full bar at 4.3 m/s, $s_g$
  with the square of the bar. `XC_POLAR_PRESETS` holds each wing's values;
  `pg-sport` is the default.
- **Reach**: Open is the farthest of 16 directions before daylight ends,
  gliding over land and up to 15 km across open water (`0.7 * L/D` above
  150 m, without thermalling over water). Below-sea-level basins (`groundM <
  -0.6 m`) classify as land. Closed evaluates 60° vertex triangles and
  ridge-midpoint equilateral T-triangles with legs of at least 1.5 km,
  bridging single-cell (`<= 7.5 km`) high-clearance non-thermal valley gaps.
  Thermalling needs 350 m between the crest and the ceiling.
- **Blocked cells**: any star hard hazard, any storm bolt, rain >= 1 mm/h, gust
  at the build's star hazard (50 km/h), 10 m gust >= 60 km/h, aloft BL layer
  wind >= 60 km/h, or a cumulus or cloud-capped base under 350 m above the crest
  on a [hilltop-bit](#cloud-base) cell. Missing inputs block too.
- **Wind-hazard parity & aloft-wind ceiling** ([polar.ts](../packages/xc/src/polar.ts), [grid-solver.ts](../packages/xc/src/grid-solver.ts)):
  both stored reach (`xc/v1`) and `/route-estimate` evaluate hazards through
  `isHardHazard` with `allowWindHazard: true`. Wind-only model hazards outside
  the 21 km convective dilation radius (including 60–75 km/h aloft wind with
  calm 10 m gusts) may be crossed up to `1.5 ×` polar trim airspeed (`54 / 58.5 /
  63 / 75 km/h` for `pg-club` / `pg-sport` / `pg-comp` / `hang-glider`, checked
  against vector-mean BL wind and individual 500 m / lift-top layers everywhere
  so directional shear never cancels, and against 10 m surface gusts at
  terminal launch and goal landings while allowing aloft cruise overflight).
  Aloft winds strictly above `1.5 ×` trim speed and 10 m gusts >= 60 km/h are
  always hard-vetoed.
  Convective means a storm bolt, rain >= 1 mm/h, or rain >= 0.1 mm/h with CAPE
  >= 180 J/kg, missing CAPE or a star hazard; the 21 km dilation spans the
  stars' 5 km rain and 15 km storm radii. Suggestions rank wind-only hazard
  corridors lower and mark them with `windAdvisory: true`.
- **Map hatching** (`XC_FRAME_HAZARD`) marks hard hazards only: daylight storm
  bolts anywhere, and rain >= 4 mm/h, 10 m gust >= 60 km/h, or aloft layer wind
  > 75 km/h within 50 km of a cell with at least 10 km of reach.
- **Airspace**. By default, surface no-go areas and control zones block a cell. A
  published free-flight sector opens a control zone to 30 m below the sector's
  ceiling. Elevated shelves cap climbs 30 m below their floor. Where a shelf
  alone prevents thermalling, [task legs](../packages/xc/src/leg-evaluator.ts)
  can glide at trim with 250 m of crest clearance until they regain working
  height in lift before the turn or enter final glide. Conditional danger
  zones rank lower and carry a `Danger` cue. Task suggestions can
  [include controlled airspace](decisions/0015-xc-airspace-danger-soft-avoidance.md).
  Every such proposal carries a clearance check. No-go limits still apply.
- **Tasks** ([xc-route.ts](../packages/contracts/src/xc-route.ts)): up to
  495 km, including 2-turnpoint vertex triangles and non-self-intersecting
  3-turnpoint ridge-baseline closed triangles (`d(0,a) + d(c,0) <= 1.05 *
  d(c,a)`). FAI triangles plan legs of at least 28.5 % (28 % scores) at 1.6
  points/km, flat triangles 15 %–28 % at 1.4, out and return and open at 1.0.
  Tasks that still work 30 min later rank higher.

## Cloud base

`surface-lcl-msl` map data encodes the surface LCL and cloud tier
([`cloudBaseBits`](../packages/forecast/src/native-fields.ts),
[wind-data.ts](../packages/contracts/src/wind-data.ts)):

- **Tiers**: `cumulus` (cumulus bit), `spreads out` (cumulus + overdevelopment),
  `maybe` (daylight thermals within 200 m of LCL), `blue` (all else).
- **Hilltop bit**: daylight land cell (terrain > 1 m) with thermals and base
  below ridge reference + 400 m where ridge >= 300 m above model ground.
- **Preview** ([`prepareCloudPlanes`](../apps/preview/src/features/lift-map/cloud-base-prep.ts)):
  smooth sky-altitude gradient (warm amber for low bases to sky blue/indigo
  high, brightened on Dark Slate) for cumulus, with a softer translucent edge
  on maybe and clear blue sky elsewhere.
- **Stable-air bits** (`STABLE_SHIFT`): near-surface stability for the Ridge
  Field ([research](research/ridge-lift.md)); the Cloud base Field ignores them.
- **Validation** (220 US airports, NOAA ISD, July 2025, GFS 12Z at 18Z/21Z,
  bases <= 12,000 ft): cumulus base bias +242 m (median miss 378 m, 39% > 500 m;
  2 m air 1.7 °C too dry). Cloud observed in 33% blue, 50% maybe, 57% cumulus,
  73% spreads out (dry West POD 0.24).

## Cloud cover

`cloud-cover-total` (unit `%`, surface, instantaneous `valid-time`) publishes total sky cover (`0–100%`) on every [configured model](reference.md#configured-models):

- **Sources**: GFS (`noaa-gfs-tcdc-total-v1`, instant `TCDC:entire atmosphere`), RRFS (`noaa-rrfs-tcdc-total-v1`, explicit-hydrometeor CAM canopy, often bimodal near `0%` or `100%` under anvil cirrus), ICON-EU (`dwd-icon-eu-clct-v1`), ICON (`dwd-icon-clct-v1`) and ICON-CH1/CH2 (`meteoswiss-icon-ch1-clct-v1`, `meteoswiss-icon-ch2-clct-v1`; all subgrid `CLCT`), HRDPS (`eccc-hrdps-tcdc-total-v1`, `TCDC_Sfc`), and all three WRF domains (`av-wrf-cloud-total-pct-v1`, max-random overlap `cloud_total_pct`). `cloud-cover-low` (`0–100%`) is also published in `map-data` on the models that carry it (all except HRDPS) to supply optical depth for the dock `Clouds` veil (`lo + highOnly × 0.42`; `lo × 0.88 + highOnly × 0.92` on `Slate`), while remaining omitted as a standalone Field because upstream vertical bounds differ across models (`≥ 642 hPa` on GFS/RRFS vs `p ≥ 0.8 × PSFC` on ICON/WRF).
- **Optical-depth caveat**: total cloud fraction weights thin high cirrus and thick low stratus equally (`0–100%`); pilots check **Cloud base** or the **Sounding** to distinguish high wave/cirrus canopies from boundary-layer overcast.
- **Encoding & display**: clamped to `[0, 100]%` (`±1e-4` GRIB quantization tolerance) and aggregated from native cells per pyramid stride (`aggregate: 'cover'`), packing area-mean `%` in the low byte, peak `%` in the high byte, and 6-bit valid share (`0..63`) in `flags` bits `2..7`. The **Cloud cover** Field unpacks mean `%`, masks coarse edge blocks below `50%` valid share (`< 32/63`), leaves `< 10%` transparent, precludes the dock `Clouds` overlay, and renders cool slate-cobalt overcast shade on daylight themes (`0.9×` alpha on `Classic` for its `1.0` default Field opacity) and luminous ice-silver on `Slate`.

## Meteogram cloud

The Meteogram draws profile moisture decks capped by total and low cover.
Because profiles stop near 400 hPa, high/mid cover comes from model bands
(`cloud-cover-high`, `cloud-cover-mid`): GFS `HCDC` (above 350 hPa, `< 350 hPa`)
and `MCDC` (642–350 hPa); ICON-EU/ICON/ICON-CH `CLCH`/`CLCM` placed at `0.4` and
`0.8` of surface pressure (terrain-following). RRFS, HRDPS, and
WRF omit mid/high bands, so their mid/high cover stays unknown. Cumulus retains
its own cover.

## Weather symbols

[`classifySky`](../packages/windgram/src/sky.ts) gives the point card, launch
page and Meteogram one of 19 symbols, or `unknown` where missing rain, total
cover or storm data leaves the choice open. Storms come first, then
precipitation from 0.1 mm/h, then cloud:

- **Storm**: a level 1 [bolt](#storm-bolts) with rain below 0.3 mm/h is dry
  lightning. Rain of 0.1–2.5 mm/h under partial cover is thundershowers. Any
  other storm is a thunderstorm.
- **Rain**: light below 0.5 mm/h, heavy from 2.5 mm/h. Partial cover makes light
  and moderate rain showers. Partial is below 65 % total cover, or below 75 %
  with a showers hazard or cumulus support.
- **Snow**: light below 0.5 mm/h (below 1 mm/h without partial cover), heavy
  from 2.5 mm/h, snow showers between under partial cover.
- **Phase**: wet-bulb temperature at surface pressure gives snow to 0.75 °C and
  sleet to 1.65 °C. Air at or below −3 °C is snow; air from 8 °C (6.5 °C at
  850 hPa or more) is rain. Without a dew point, air gives snow to 1 °C and
  sleet to 1.8 °C. A moist layer above 0.5 °C within 3.5 km over air at or below
  −0.5 °C turns snow to sleet, so freezing rain draws as sleet.
- **Cloud** by total cover: clear below 12 %, mostly clear below 35 %, partly
  cloudy below 65 %, mostly cloudy below 85 %, then overcast. Low cloud or
  overdevelopment lifts mostly clear to partly cloudy. High clouds needs total
  cover of at least 50 %, no low cloud or overdevelopment, low cover below 25 %
  and mid cover below 28 % where known, and high cover of at least 50 %. Where
  high cover is unknown, a profile without cumulus or a moist layer below the
  high band stands in.

A Meteogram symbol covering several hours shows any storm in them, or
precipitation when at least a third are wet.

## Visibility

`native-visibility-v1` carries modelled horizontal distance at the surface in metres.
[GFS v16](https://github.com/NOAA-EMC/UPP/blob/release/gfs_v16/sorc/ncep_post.fd/CALVIS.f#L150-L164)
uses cloud and precipitation species.
[RRFSv1](https://repository.library.noaa.gov/view/noaa/72271/noaa_72271_DS1.pdf#page=31)
also accounts for smoke and dust extinction. Both feeds supply `VIS:surface`.
Local fog, ridge obscuration and the view from launch can differ from the model cell.

- The point card uses the native profile cell and valid hour of the star assessment.
  Below 5 km, the warning chip adds the Visibility glyph. Hover or tap the chip
  for the distance. The threshold follows the experimental map colours.
  Missing readings, older saves and stale runs can leave the chip absent.
  Selecting the separate map layer in Auto can switch to a coarser model.
- The field is clamped to 0–60,000 m. Overview tiles pool minima so a poor
  pocket remains visible. Experimental map bands are magenta below 1.5 km,
  vermilion from 1.5 km, steel blue from 5 km and transparent from 10 km
  (6.2 mi). Rain fill is suppressed.
- Stars and suggested windows are independent of this reading.
  See the [archived comparison](research/visibility.md).

## Algorithm sources

Solar, thermodynamic, and dry-lift equations adapt Windgrams
([provenance.json](../packages/forecast/provenance.json)). Source-data and
third-party licenses live in [THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt).
