# Science and sampling

How a forecast is calculated: the lift in one column of air, the stars, storms and cloud of
that column, then glides and flights across many. The
[reference](reference.md#methods-and-normalized-inputs) has the inputs, constants and limits
of each method. Where this page says what the map draws, it means v1.

## Input fields

Every model is brought to the same columns: heights above sea level, wind relative to true north,
no levels below ground, and a mark where a value is missing. ICON-CH leaves out every second
level higher up, to stay within 37.

ICON and ICON-CH publish neither humidity at 2 m nor the height of the boundary layer. Humidity
comes from the dew point. The boundary layer ends where the bulk Richardson number, counted from
the lowest level, first reaches 0.25
([Seidel et al. 2012](https://doi.org/10.1029/2012JD018143)).

Lift needs daylight, a sun above −0.833°, at the start, the middle or the end of the interval.
[Stars](#star-rating) need it at the hour. In the dark there is no lift.

## Statistical windows

Heat fluxes and rain are means over the interval before the hour. The temperatures they are
paired with are those of the hour.

- **GFS, ICON, ICON-EU and ICON-CH** publish fluxes as a mean and rain as a sum since a start
  $a$, which for GFS moves on at each reset. Two sums differ by the rain of the interval. Two means
  give its flux:
  $\frac{(t_2 - a)\,\overline{X}_{[a,t_2]} - (t_1 - a)\,\overline{X}_{[a,t_1]}}{t_2 - t_1}$.
- **RRFS** publishes the last hour.
- **WRF** is averaged over each interval, and a missing part leaves the interval missing.
- **HRDPS** publishes the rain of the last hour, but fluxes only at the hour itself.

Rain slightly below zero, within the packing error of GRIB, counts as zero. Anything lower is
unavailable.

## Lift depth and usable top

A parcel starts at the 2 m temperature, cools by 9.8 K/km as it rises, and stops where it is no
longer warmer than the air. That depth and the heat flux give Deardorff's velocity scale $w_*$,
and Lenschow's profile the updraft at each height. The usable top is where the updraft falls to
1.2 m/s, the sink of a wing.

- The parcel is dry. Usable lift does not stop at cloud base.
- If the lowest level is already warmer than the parcel, the air below it is extrapolated to
  the ground. A parcel no warmer than that has no lift.
- If the profile ends before the parcel stops, the depth ends there and is flagged.

### Thermals and cloud

`thermal-top-msl` and `thermal-velocity` also count convection that is too weak to use. Where
the lowest level is stable over heated ground, the depth is that of the model's boundary layer,
at most up to that level, or else a shallow one from the heat flux.

The climb that the [stars](#star-rating) rate stops at the condensation level of surface air.
Fog or stratus below does not stop it, and counts as low cloud instead.

## Terrain columns

Each cell of the terrain grid has a column of its own, blended from the model columns around it
with horizontal weights $w_i$:

- **Heating.** A donor passes on how much warmer its 2 m air is than its profile at the ground:
  $\delta_0 = \sum_i w_i\,(T_{2m,i} - E_i(h_i))$. The parcel of the cell starts at
  $E(h_f) + \delta_0$.
- **Height.** A donor counts in full above its own ground and fades out over a set depth below
  it, so that tops stay continuous along the terrain.
- **Moisture and heat flux** fade in the same way. Relative humidity is what is blended. The
  temperature and pressure of the cell turn it back into specific humidity.

At the height of a single donor, the result is that of the model. A cell below the reach of
every donor falls back to [terrain clearance](#terrain-clearance). On a
[coast](research/gfs-coast.md), land and water both contribute.

Background: [TopoSCALE](https://doi.org/10.5194/gmd-7-387-2014) and a
[review of boundary layers over mountains](https://doi.org/10.3389/feart.2015.00077).

## Temperature at launch

[`groundAir`](../packages/air/src/read/ground.ts) moves the 2 m temperature from the model's ground
to launch along the free air. Where launch is lower, it follows the lapse of the model's lowest
300 m, from none (isothermal) to dry adiabatic. In a valley's cold pool, which a coarse model does
not resolve, this tends to read warm over ICON-EU; GFS's own 2 m value can run colder. Against
METARs at Alpine valley stations 300 to 1,000 m below the model's ground, it was 1.5 to 3 °C closer
than the dry adiabat by night and by day, over two midwinter days only (#2372).
The dew point is the profile's at or above the model's ground; below it, the model's 2 m dew point
at constant mixing ratio ([Stull, Practical Meteorology, eq. 4.4](https://www.eoas.ubc.ca/books/Practical_Meteorology/mse3/Ch04-Moist.pdf#page=9)),
about 1.8 °C warmer per km. More than 1,000 m below the model's ground both are unknown. The
Windgram's bottom row, the values line at launch, v1's Meteogram curves and v2's Meteogram
temperature row show them. v1's Meteogram symbols and both apps' launch pictures
([`readAt`](../packages/air/src/read/site.ts)) judge rain, sleet or snow in that air, looking for a
warm layer aloft from the launch up, and the pictures draw where snow melts in it; so in a cold pool
they may read rain where snow falls. Where that air or its dew point is unknown, they judge at the model's ground.
The map, cloud, storms and the freezing level stay the model's.

The Sounding's trigger temperature is at the same height. Thermals rise dry adiabatically from
launch to 250 m above it ([`triggerOf`](../packages/sky/src/paint/column.ts)). It shows at hours
without lift, only above the temperature at launch, and not where that is unknown.

## Terrain clearance

For a valley that no model column reaches down to. The top of convection and the buoyancy
$B = w_*^3 / \mathrm{depth}$ are blended from the columns around, and the usable lift is solved
again above the valley's own ground. All of those columns must have lift. If none has, neither
has the valley. A mix, or missing terrain, is unavailable.

## Sampling

A point is blended from the four cells around it:

- If cells without lift hold more than half of the weight, there is none. Otherwise they count
  as the height of their ground.
- If one is missing or outside, the nearest cell answers.
- Wind leaves out cells whose ground is above the height asked for.
- Stars, their reason and the storm level are those of the nearest cell. So is convergence,
  where one of the four was left out.

## Ridge lift

[Ridge](research/ridge-lift.md#method) turns the wind 50 m above ground onto the terrain, averages
the climb along a sustained rising face, scales it by the ruggedness around, and takes off the
sink of straight flight. Behind each ridge, a sweep follows the descent until rising ground
stops it.

## Boundary-layer convergence

Air that rises or sinks in the boundary layer for another reason than terrain or waves. HRDPS
publishes too few levels of vertical motion for it.

- `bl-w`: the smoothed mean vertical motion in the upper three quarters of the layer
- `bl-terrain-w`: the part of it that terrain and waves explain
- `bl-convergence`: the rest
- `bl-wind-convergence`: $-\nabla \cdot \mathbf{V}_{10}$ of the 10 m wind

### Filtering and terrain/wave removal

A cell is left out where the layer around it is shallow, dark, not convective or showery. Each
column then loses the larger of two parts, but never more than it has:

- **Terrain:** the wind up the slope, $\mathbf{V} \cdot \nabla h$, which decays with height
- **Waves**, on grids up to 4.5 km: motion that continues above the layer, where the wind there
  is strong enough and the [terrain around](research/convergence-relief.md) high enough to raise
  a wave

What is left is smoothed over about one cell. The map traces lines at least 6 km
and three cells long, on grids up to 12 km.

## Star rating

How good an hour is for thermal soaring on a paraglider, from ½ to 5. The climb and the height set
the quality, and the lowest of several caps limits it. The app names what decides. The
[reference](reference.md#native-star-rating-v19) has every curve.

### Quality

- $q = (2\min(c, h) + \max(c, h)) / 3$, of a climb score $c$ from $w_*$ and a height score $h$.
  Height reaches up to cloud base, and starts from the ground raised halfway to the ridges
  around.
- Cumulus adds up to ¼ on a high day. A blue day loses up to ¼. Very strong thermals limit it.
- Relief is the 10th to 90th percentile of the terrain within 10 km, further on coarse grids. The
  stricter rules for mountains fade in between 200 and 400 m of it.

### Caps

- **Wind**, in three bands: the lowest 500 m, the air near the ridges, and the climb above them.
  Strong thermals ease the limits over flat land, and not near mountain ridges.
- **Gusts.** The maximum of an interval counts for less than a gust at the hour, and thermals
  explain part of a gust. Both allowances run out at 36 km/h.
- **Storms:** CAPE, by how far thermals rise above the cloud base of surface air, and above
  600 J/kg even where they stay below it.
- **Spreading cloud:** how far they rise above that of mixed air, and the humidity at their top.
- **Low cloud**, mostly in blue or weak hours.
- **Rain.** On grids up to 4.5 km, that of the wettest cell within 5 km.
- **Missing** CAPE, gust, rain or wind: 3 at most.

### Hazards, cautions, night, and bit encoding

A **hazard** withholds the stars and hatches the map:

- rain from 1 mm/h, a shower, a storm, or a [bolt](#storm-bolts)
- gusts from 50 km/h, or a mean wind from 38 km/h at 10 m
- wind from 50 km/h in the climb, or from 45 km/h both low and above
- any limit on wind passed while part of the profile is missing

A **caution** leaves at most ½:

- gusts from 40 km/h
- wind from 45 km/h, or from 38 km/h both low and above. In mountains, from 36 km/h up to the
  ridges and 40 km/h above them
- wind below 60 km/h that would be a hazard, but that the climb stays clear of. Either it
  starts at least 1,000 m above both the ground and the ridges, or an inversion shields the
  climb. That inversion warms by at least 1 °C and 0.2 °C per 100 m, holds against the shear
  (bulk Richardson number from 0.25), and has its lid above the ridges and at least 200 m above
  the ground. The usable lift ends under it, with no gale on the way.

A **storm** or a shower spreads: within 15 km it is a hazard, within 30 km it leaves at most 1. A
bolt alone does not spread. A deck of low cloud below the top of the lift is flagged.

At **night** the hazards of rain, storm and wind remain, and any other hour has 0.

`star-rating-reason` packs what decides (`STAR_FACTORS`) and every check (`STAR_CHECK_*`). A
[replay](research/wind-hazard-replay.md) tries other wind limits on a past hour.

## Storm bolts

A bolt marks a thunderstorm, at any hour of the day or night:

| Level | Meaning | Needs |
|---|---|---|
| 1 | Dry lightning | Less rain than level 2, model lightning within 5 km, CAPE of 400 J/kg within 15 km |
| 2 | Thunderstorm | Rain of 0.3 mm/h, CAPE of 400 J/kg within 15 km, or of 600 J/kg on grids up to 4.5 km |
| 3 | Thunderstorm with lightning | Level 2, and model lightning within 5 km |

Only RRFS forecasts lightning, so only RRFS has levels 1 and 3. CAPE is that of the most unstable
parcel where the model publishes it.

Bolts are [scored against lightning](research/storm-bolts.md) for GFS and RRFS over the eastern US
in summer.

## Glide reach

The cells a wing can glide to from a launch, in still air or in the forecast wind, without lift or
sinking air.

- Each cell on the way needs a clearance of 50 m, or of **Min arrival** if that is more. After
  launch it grows from nothing, by half of the height lost, so that a gentle slope stays in
  reach.
- **Min arrival** judges the cell of arrival alone, so below 50 m the map shows arrivals lower than
  the clearance.
- A pinned arrival is checked against the full terrain.
- Each hour carries the [hazards](#hazards-cautions-night-and-bit-encoding) of the launch.

Half was chosen on ten launches, in still air at 5.7:1. With the full height lost, gentle ones keep
less than half of their nearest 2 km. With half of it, four in the mountains keep 83–95 % of what
they reach without clearance, and Mystic 45 %.

## XC reach

How far a wing flies across country from each cell of land, by the hour it starts. The
[XC file](operations.md#xc-file) holds Open and Closed reach for the map, and `/route-estimate`
suggests tasks from one launch. Both use the cells of the model, merged on fine grids to about
6 km over node-aligned sub-cell footprints: a pooled cell counts as soarable land once at least a
quarter of its known lift sub-cells have lift (averaging lift over those sub-cells, and land height
over land sub-cells), pools $w_*$, cumulus base (when convective cumulus reaches half the convective
sub-cells without a drier upper ridge) and same-column cumulus clearance at native spacing over
convective ($w_* > 0$) sub-cells first so cold lake or coastal water pixels leave land cloud base
intact, takes the worst hazard, and sets its barrier crest to the 4-connected minimax sub-cell
height so continuous ridges block while isolated corner spires drop out.

- **Climb** is 0.72 of the peak net climb below cloud base. Working height above
  `min(0.5 * (ground + crest), ground + 150)` scales it, from nothing at 200 m to all of it at
  750 m, and cumulus that spreads takes off more.
- **Drift** is the wind 500 m above ground, averaged with the wind at the top of the lift where that is
  650 m up.
- **Speed** across country is $V = V_g\,c / (c + s_g)$ for a climb $c$. Glide speed $V_g$ and sink
  $s_g$ rise with the climb, as the pilot pushes more bar. `XC_POLAR_PRESETS` has the wings.
  A suggested route also drifts with the wind while it climbs from launch and back to the top of
  the lift, the climbs outside that average. The rest of the leg flies from the drifted point,
  credited up to 3 km and never more than half of the leg left, because lift, hazards and airspace
  are read along the turnpoint line. The map leaves this drift out, so a suggestion's Open can
  differ a little from the map's.
- **Open** is the farthest of 16 directions before sunset at each cell, on the map and in
  suggestions, and before the last forecast frame where the run ends in daylight. It glides over
  up to 15 km of water. The map starts after the climb from the ground to cloud base and ends its
  final glide by sunset where the glide starts, as a suggested route does.
  **Closed** is the longest equilateral triangle, begun at a corner or halfway along a side; on the
  map each leg is at most half the Open reach from the same launch, and the circuit's time starts
  after the same climb.
- **Steep flanks:** a launch at least 300 m below its cell's crest with 350 m of legal airspace
  above launch and a covered neighbour crest within 150 m of launch height climbs out and returns
  through the valley-facing open hemisphere while keeping the back-wall crest blocked.
- **Blocked** cells: a calm-wind star hazard (`< 30 km/h` gusts and aloft wind), a storm bolt, rain
  from 1 mm/h, gusts from 60 km/h, wind above 1.5 times the trim speed of the wing, convective
  cumulus with less than 350 m of same-column clearance or a cloud-capped ceiling less than 350 m
  above a crest with [hilltops in cloud](#cloud-base) (including pooled cells with at least 300 m of
  relief), and missing data.
- **Wind** that is the only hazard can be crossed up to that limit, unless convective precipitation
  is within 21 km (a storm bolt, CAPE-backed showers, or a calm-wind star hazard with rain;
  wind-driven zero-CAPE rain stays local). That spans the 5 km for rain and the 15 km for storms of the
  [stars](#hazards-cautions-night-and-bit-encoding). Gusts at launch and goal have the same limit.
- **Airspace:** no-go areas and control zones from the ground block a cell. A published sector for
  free flight opens its zone. Airspace above ends the climb 30 m below its floor. A floor given
  as height above the ground counts from the lowest ground in the cell, water included.
- **Suggestions** go up to 495 km by the rules of XContest. They rank higher if they still work half
  an hour later, and lower across windy cells or danger areas, and mark tasks that touch an
  uncovered cell or regional border with `Model edge`. Where the run ends in daylight with half an
  hour of light still to come, they show `Forecast ends` with its time. Each type shows its best task
  and up to two that go elsewhere and rank within 15 % of it. Under airspace too low to climb, they
  glide on with 250 m above the crests until they reach lift. The pilot can
  [allow controlled airspace](decisions/0015-xc-airspace-danger-soft-avoidance.md).
- **Hatching** on the map marks storms, and near reachable cells rain from 4 mm/h, gusts from
  60 km/h and wind above 75 km/h.

## Cloud base

The condensation level of surface air, and the cloud to expect there:

| Tier | When |
|---|---|
| Cumulus | Thermals form cumulus |
| Spreads out | That cumulus overdevelops |
| Maybe | Thermals by day end less than 200 m below the base |
| Blue | Anything else |

**Hilltops in cloud** marks thermals under a base less than 400 m above the ridges around, where
those stand at least 300 m above the model's ground.

Against 220 US airports in July 2025 (GFS 12Z at 18 and 21 UTC, bases up to 12,000 ft), the
median cumulus base was 242 m too high, because the air at 2 m was 1.7 °C too dry. The median miss
was 378 m, and 39 % missed by more than 500 m. There was cloud in 33 % of blue hours, 50 % of
maybe, 57 % of cumulus and 73 % of spreads out. In the dry West, 24 % of the cloud was forecast.

## Cloud cover

The share of the sky under cloud at the hour. It counts thin cirrus as much as thick stratus, so
**Cloud base** or the **Sounding** tell which it is. RRFS often jumps between 0 and 100 % under
anvils.

Low cover feeds the cloud veil on the map. It is no Field of its own, because models end it at
different heights: 642 hPa on GFS and RRFS, 0.8 of the surface pressure on ICON and WRF.

## Meteogram cloud

The Meteogram draws cloud where the profile is moist, limited by the model's own cover. Profiles end
near 400 hPa, so middle and high cloud come from the model: above 642 and 350 hPa on GFS, above 0.8
and 0.4 of the surface pressure on ICON. RRFS, HRDPS and WRF publish neither, and there it stays
unknown.

## Weather symbols

One symbol for an hour, on the point card, the launch page and the Meteogram. Storms come first,
then precipitation from 0.1 mm/h, then cloud. If a missing value could change the choice, it is
unknown.

- Rain from a partly clear sky is a shower. A level 1 bolt with hardly any rain is dry lightning.
- Snow turns to sleet at a wet-bulb temperature of 0.75 °C and to rain at 1.65 °C. Warm air above
  freezing ground also makes sleet, which is how freezing rain shows.
- High clouds needs at least 50 % of cover, and little lower down.
- Over several hours, any storm shows. Precipitation shows if a third of the hours are wet, one has
  1 mm/h, or all have 1.5 mm together.

## Visibility

The distance to see at the surface. [GFS](https://github.com/NOAA-EMC/UPP/blob/release/gfs_v16/sorc/ncep_post.fd/CALVIS.f#L150-L164)
derives it from cloud and precipitation, and
[RRFS](https://repository.library.noaa.gov/view/noaa/72271/noaa_72271_DS1.pdf#page=31) also from
smoke and dust. Valley fog, cloud on a ridge and the view from launch can differ.

Below 5 km the point card, the launch page and the 3D view warn. The stars leave it out
([comparison](research/visibility.md)).

## Algorithm sources

The equations for sun, thermodynamics and dry lift adapt Windgrams
([provenance](../packages/forecast/provenance.json)). Licences are in the
[notices](../THIRD_PARTY_NOTICES.txt).

### Pilot thresholds and their sources

Use the method or reader that makes the decision. The links below distinguish physical
references and comparisons from the changes that introduced local heuristics.

| Decision | Owner | Evidence and limits |
|---|---|---|
| Speed, height and displayed bands | [Conversions](../packages/soaring/src/scales.ts), [display scales](../packages/contracts/src/display-scales.ts), [rounding](../packages/contracts/src/units.ts) | [NIST conversion factors](https://www.nist.gov/pml/us-surveyfoot/revised-unit-conversion-factors). The displayed knot factor retains its historical precision at rounding boundaries. |
| Sun, lapse rate and cloud phase | [Orbit](../packages/solar/src/orbit.ts), [thermodynamics](../packages/thermodynamics/src/constants.ts) | [NOAA solar calculation](https://gml.noaa.gov/grad/solcalc/calcdetails.html), [ice saturation](https://doi.org/10.1256/qj.04.94) and Windgrams above. The cloud humidity blend and the GFS decoder use different phase intervals. The positive RH floor protects the dew-point logarithm. Its precise value comes from [the original conversion](https://github.com/avlayers/av-layers/commit/6e6db5885). |
| Lift, rain and storm ratings | [Method parameters](../packages/soaring/src/parameters.ts), [warning thresholds](../packages/soaring/src/thresholds.ts) | [Star rating](#star-rating) and [wind replay](research/wind-hazard-replay.md). The [fallback day ranking](../packages/windgram/src/point-view-mode.ts) predates stars and retains [its wind discounts](https://github.com/avlayers/av-layers/pull/142). |
| Cloud, shear and precipitation cues | [Shared weather rules](../packages/contracts/src/weather.ts), [weather symbols](../packages/windgram/src/sky.ts), [Air](../packages/air/src/rules.ts) | [Windgram](https://github.com/avlayers/av-layers/pull/144) and [weather symbols](https://github.com/avlayers/av-layers/pull/1536) give the display history. The [Air wet-bulb coefficient](../packages/air/src/air.ts) is consistent with a rounded heat balance. Its original derivation is unconfirmed. |
| Launch and ridge wind | [Launch fit](../packages/client/src/client-launch-fit.ts), [slope sectors](../packages/air/src/slope.ts), [ridge](../packages/soaring/src/ridge.ts) | [Launch rules](https://github.com/avlayers/av-layers/pull/226) and [ridge study](research/ridge-lift.md). Both maps stop ridge lift at 50 m wind ≥ 36 km/h or 10 m gust ≥ 44 km/h. V1 can hatch the area. V2 leaves it uncoloured. |
| Glide and XC suggestions | [Glide](../packages/soaring/src/glide.ts), [XC flight](../packages/xc/src/flight.ts), [polar](../packages/xc/src/polar.ts), [search](../packages/xc/src/candidate-graph.ts) | [Ten-launch comparison](#glide-reach), [speed model](https://github.com/avlayers/av-layers/pull/1580), [shorelines](https://github.com/avlayers/av-layers/pull/1774), [shelf clearance](https://github.com/avlayers/av-layers/pull/1808) and [danger areas](decisions/0015-xc-airspace-danger-soft-avoidance.md). Search weights and water reserves are design choices. |
