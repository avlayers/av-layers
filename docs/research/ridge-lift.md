# Ridge lift Field: research and plan

Research and a reviewed plan for a ridge lift map Field, dated 2026-12-17.
The Field is in the dock and Layers. [#995](https://github.com/avlayers/av-layers/issues/995)
tracks the Field; [#332](https://github.com/avlayers/av-layers/issues/332)
keeps the launch verdict.

**Verdict.** Ridge lift can be built cheaply and is worth building as a map of
*where* lift sits for the forecast wind. Compute the terrain half once as
static tiles, multiply by each hour's wind on the client, and show net climb.
The launch "soarable" verdict stays parked under #332's bar, because the wind
forecast decides whether a ridge is on and the Field inherits its error.

## Short answers

- **Possible.** Ridge lift is wind deflected up a slope. Linear potential flow
  over real terrain needs only terrain and the wind near the slope, and the
  client already loads both. The spike below put lift on every windward face
  and sink on every lee face, peaking at 2 to 3 m/s of rising air (w/U 0.25 to
  0.4), in 0.1 s of terrain math.
- **Where it runs.** The terrain half (how each slope turns a 1 m/s wind into
  lift) never changes, so it is computed once as static terrain tiles
  ([Constraint 4](../roadmap.md#constraints)). The client projects the response onto the hour’s
  wind and checks shelter along the flow. Per-view terrain math on a phone costs 2 to 9 s; a
  global product per model run costs tens of GB per run.
- **WRF.** 1.5 to 3 km grids cannot resolve the 200 m to 3 km ridges pilots
  soar. WRF helps as a better wind where it runs, and possibly as one small
  100 to 300 m nest for calibration.
- **Demand.** Narrower than thermals but real: SkySight, Airmass and Soarcast
  all added ridge lift in 2026, all paid. It serves mountain launches that need
  wind to start, school, evening and coastal ridge soaring, hang glider ridge
  runs, and every pilot's lee check ([pilot workflows](../pilots.md)).

## Spike

![Rising air 150 m above Massanutten and the Shenandoah ridges for an 8 m/s wind from 290°: red on windward faces, blue in the lee](img/ridge-spike-massanutten.webp)

Massanutten and the Shenandoah ridges, Virginia, about 46 km across: 60 m
terrain, wind 8 m/s from 290°, rising air 150 m above the ground. Red rises,
blue sinks, faded below 0.25 m/s. The symmetric blue in the lee is where linear
theory is wrong; the Field draws a lee hatch there with no value. Terrain:
[Mapterhorn](https://mapterhorn.com/attribution).

## What others do

Details come from each product's own pages, checked 2026-12-17, and were not
independently verified.

| Product | What pilots see | Method | Lesson |
|---|---|---|---|
| [SkySight](https://skysight.io/news/100-metre-wind-and-ridge-forecast/) (Sept 2026) | 100 m wind, lift, sink, lee recirculation; app and flight instruments | AI downscaler trained on 100 m CFD runs, fed by their 900 m model; 48 GPUs, over €100k; no accuracy numbers published | Lee rotor and flow splitting need CFD-class physics. We do not match it and must not imply we do |
| [Airmass](https://airmass.app/about) (Pro) | Ridge Lift at about 0.3 to 0.4 × ridge height above the crest; Usable Top; Lift & Sink with lee rotor as black stripes; Launch & Climb-out classes ([guide](https://airmass.app/guides/Airmass-Wx-Forecast-Layers.pdf)) | "Potential flow over real terrain" at 100 m, per model run, static tiles from zoom 8 | Closest to this plan. Lee is a hatch with no value; the usable top is what pilots act on |
| [Soarcast](https://soarcast.net/), [Vulture](https://vulture.aero/features) | Ridge lift red and blue (Vulture overlays SkySight's) | Not published | Even a simple layer sells as a paid feature |
| [XC Skies](https://docs.xcskies.com/home/documentation/xc-skies-layers), [Meteo-Parapente](https://portal.meteo-parapente.com/help/user-manual/), [TopMeteo](https://topmeteo.eu/en/topmeteo-home/products/) | No ridge layer | None | None |
| [Paraglidable](https://paraglidable.com/) | Per-spot flyability probability | Neural net on about 2 M logged flights | Flight logs serve as validation truth; it cannot say where on the hill |
| RASP | Model vertical velocity at heights | WRF at 1.3 to 4 km | Model w smears small ridges; Convergence's Terrain and wave switch already draws it |

Research behind the cheap methods:

- **Brandes and Ombalski (2004)**, the bird-migration standard,
  `w = U sin(slope) cos(wind − aspect)`, over-reads by up to 5× at 160 m against
  LES.
- **[EVVE](https://pmc.ncbi.nlm.nih.gov/articles/PMC10976793/)** (NREL, 2024,
  [code](https://github.com/NREL/EVVE)) adds height decay, upwind sheltering
  and multi-scale smoothing. At the Alaiz ridge mast its mean error fell to
  0.11 m/s at 120 m and 0.19 m/s at 40 m. Neutral air only; lee and separated
  flow not handled.
- **[Liechti (Technical Soaring, 2010)](https://ts.journals.publicknowledgeproject.org/index.php/ts/article/download/37/33/135)**
  calibrated slope lift on 15 Appalachian ridge flights; ground-speed bias fell
  from 20% to 4%. It false-alarms when wind runs along a ridge.
- **Linear potential flow**, `w(k, z) = i (k·U) ĥ(k) e^(−|k| z)` (stratified
  form: Smith 1980), is what Airmass names. It fails on cliffs, in the lee and
  in strongly stable air.

## Method

**Terrain response tiles (built once).** [`apps/batch/src/ridge`](../../apps/batch/src/ridge/README.md)
reads Mapterhorn terrain at zoom 10 in 512 px tiles (54 m at 45° latitude),
pinned by the `planet.pmtiles` ETag, with a 40 km halo, and computes rising air
for a 1 m/s east and a 1 m/s north wind at 50 m above the ground (format 2;
format 1 also carried 150 and 300 m, which Perdigão could not confirm).
A 12 km Gaussian background is removed first, so neighbouring tilings agree
within one 0.01 step; a ridge 10 km wide keeps 96% of its peak and one 16 km
wide 88%, so broad massifs and long escarpments read slightly weak. A relief
plane (max − min over a 6 km square) and a steepness plane (area RIX: the
share of ground within 3.5 km steeper than 0.3, at 1 km pixels) ship beside
it, in one deflate file per tile; flat tiles are not stored. Latitudes beyond 70° read
unknown. The response is linear in wind only for neutral air with locally
uniform wind; that approximation is what validation tests. The client rules evolve independently of the [terrain build](../../apps/preview/src/features/ridge/ridge-release.ts).

**Terrain caveats.** Copernicus GLO-30 is a surface model, so forest edges and
buildings count as terrain. The 50 m plane damps features under about 300 m,
cells with under 30 m of relief within 3 km draw nothing, and a forest-edge
fixture measures what is left. Regional laser data is bare earth, so values
shift slightly at those borders.

**Client v5 close-up response** ([#1305](https://github.com/avlayers/av-layers/issues/1305)).
The [detail release](../../apps/preview/src/features/ridge/ridge-release.ts)
is pinned for the production API. At source z11 the [worker](../../apps/preview/src/features/ridge/ridge.worker.ts)
can replace a settled view with four independent responses per z10 cell.
This halves the spacing to about 27 m at 45°. Both scales must clear the
cliff and shallow-face tests. The upwind sweep, relief and RIX keep their
z10 footprints. Where both slopes exceed the face threshold, add the z10
face average minus its local response to the z11 response. Paint and sample
the whole crop at the same resolution. A missing child keeps the z10 view.

**Client v4 wind** ([#1256](https://github.com/avlayers/av-layers/issues/1256)).
Ridge estimates 50 m wind on a 17 × 17 lattice per map tile using a log
profile between model surface wind (10 m) and wind 100 m above fine terrain.
At source z11 and for a standalone pin, the [wind loader](../../packages/client/src/client-wind.ts)
samples native columns at the local terrain height plus 100 m. It loads only
the wind and terrain chunks that contribute to the lattice. Source z9–10
and views that exceed detail coverage or capacity use the overview, which
averages vectors sampled above fine terrain at native nodes. A missing
wind leaves the adjacent lattice squares unknown. A pin on a cached image
requires the same wind resolution for its unrounded reading.

The 10 m gust and the stable-air class come from their
map fields on the same lattice. The [worker](../../apps/preview/src/features/ridge/ridge.worker.ts)
decodes response tiles and paints the visible part of each 512 px tile at z9–11.
[Ridge](../../apps/preview/src/features/ridge/ridge-field.ts) prepares one hour
at a time in Clock order while the terrain and nearer hours fit in memory.
A single indexed image holds the climb and hazard
pattern for a view. The selected hour and hatch switch choose the colours.
A new build or crop drops the prepared hours.

**Terrain and hazard rules since client v3** ([#1191](https://github.com/avlayers/av-layers/issues/1191)).
[Ridge rules](../../apps/preview/src/features/ridge/ridge-rules.ts) own the thresholds.
The terrain planes approximate the gradient of the smoothed, background-removed
surface. Integrating their mean over each 2 × 2 pixel cell along the wind gives
a local height change. The [worker sweep](../../apps/preview/src/features/ridge/ridge-lee.ts)
uses world-aligned lines and reads up to 8 km upwind. It splits a block
when wind at or above the lee threshold differs by more than 3° from the centre,
down to 32 cells across at every zoom. Where shelter applies, a local
direction more than 10° from the sweep reads unknown.

- **Net ridge climb** at 50 m is `exp(−RIX) × w − 1 m/s`, with
  `w = u E + v N` before averaging.
  The sink represents straight flight near minimum sink
  ([example polar](https://www.flybgd.com/en/paragliders/wasp--paraglider-2021-1179-0.html)).
  Shallow responses (`w/U ≤ 0.18`) need 25 m of continuous rise to reject
  canopy edges. The ramp starts at 0.05 m/s and shares Climb's colours
  from 0.6 m/s. Gradient magnitude above 0.85 marks a local cliff as unknown.
- **Windward face.** On a sustained rise, the sweep averages the last 50 m
  of the response along the wind, up to one neighbouring cell. Both samples
  must rise faster than 0.18 m/m and pass the cliff check. The correction
  grows from zero at the sweep's minimum wind. This working assumption
  smooths both the peak and the upper shoulder. It ends before the descent.
- **Lee** starts at 15 km/h. A slope with `w/U ≤ −0.18` enters lee after 25 m
  of descent. A continuous drop of 45 m or more over the last 2 km that
  includes such a slope casts a wake. From the foot, the ceiling falls
  one metre per five downwind until the terrain reaches it or 6 km elapse.
  Overlapping wakes expire independently. A failed upwind tile leaves
  shelter unknown until it passes out of reach.
- **Too strong:** 50 m wind at or above 36 km/h (the stars' strictest wind
  caution) or the model's 10 m gust at or above 44 km/h (the stars' gust
  hazard until v19 raised it to 50 km/h).
- **Unknown:** missing wind, a stored terrain tile or map tile that failed to
  load, a steep face (owner decision 7), a missing gust where the wind alone
  is not already too strong, and unbuilt tiles beyond 70° (no ocean there
  to explain them).
- **Clear:** sea, ground with under 30 m of relief (except lee carried onto
  it), and night: the Field runs to sunset. Too strong and stable air hatch
  only ground with relief. Rain and storms draw over it from the Rain
  overlay.
- **Order:** night and flat ground outside lee are clear; then unknown data;
  on ground with relief, too strong, then a missing gust; then lee; then
  stable air, a steep face and colour;
  four hatch patterns (crossed two-tone, one diagonal, level lines, dots),
  checked at 320 px, zoom 9 to 10 and in glare.
- **Hazard hatching** starts off. The switch controls strong wind, lee and
  inversion patterns. Their exclusions, unknown dots and launch warnings
  remain active. The key follows the switch.
- **Hover and touch reticle.** Read the selected hour's indexed cell at the
  pointer or ring. Net climb uses the painted ramp sample, with a lower
  bound at the last colour. The open pin shares its unrounded climb in
  its own cell. Clear cells show a dash. Hazard and unknown cells keep
  their labels with hatching off.
- **Key:** the ramp, the hatch swatches labelled `too strong ≥ 36 km/h · gust 44`,
  `lee`, `inversion` and `unknown`, and `50 m AGL · sink 1 m/s`, in the
  pilot's units; `Ridge` and `inversion` open their `ⓘ` terms, following the [UI text](../../AGENTS.md#ui-text)
  rules. The limits below (wind-made lift only, crest speed-up, stable air,
  rotor reach) live in this doc and the `ⓘ` help.

**Point card.** The [card](../../apps/preview/src/features/point/point-card.tsx)
shows positive net ridge climb beside the thermal reading in the pilot's
units. The pin uses the same terrain response and wind as the map.
The [Perdigão measurements](#physics-validation-results-perdigão) left
lift at 150–300 m unconfirmed, so the card omits a ridge top.

**Stability.** Stable inland hours missed on Perdigão (no lift where the
model put 0.29 × the wind, whatever the Froude number), so the Field hatches
stable air from the near-surface stability class the batch writes on the Cloud
base field (`STABLE_SHIFT` in
[wind-data.ts](../../packages/contracts/src/wind-data.ts)). The hatch needs a
bulk Richardson number of at least 0.05, the 5th percentile of Perdigão's
stable windows, taken at the class's lower edge: slight hatches up to 5.7 m/s
of 50 m wind (at 0.5 K), strong up to 8.1 m/s (at 1 K), so every hatched cell
clears the bar. Perdigão's stable windows
reached 7.4 m/s of approach wind, so the strong limit is a short
extrapolation. Coastal stable onshore flow is hatched unless the land side
mixes, until pilot truth says otherwise. Model nights are often too well
mixed, and an isobaric level well above 100 m thins a shallow inversion: both
make the hatch under-fire. An unknown class, or a build without the field
(runs before the bits shipped), draws no hatch. If the stability request
fails, [the renderer](../../apps/preview/src/features/ridge/ridge-render.ts)
marks otherwise eligible terrain unknown at winds up to 8.1 m/s.

**Convergence is unchanged.** Ridge and Convergence are separate Fields, never
summed: Convergence shows model-resolved lift through the boundary layer, Ridge
shows near-slope lift from 60 m terrain.

**Licences.** The spike records each terrain source's terms for derived tiles
and the attribution to show (GLO-30 allows it with attribution; laser sources
that forbid it fall back to GLO-30). A decision record covers the new static
asset kind.

## Where it runs

| Option | Cost | Verdict |
|---|---|---|
| **Static response tiles + client sweep** | One-off job of about 130 one-core hours; 28 GB for all land below 70° (measured, below), $0.42 a month ($0.52 from 2027) | Chosen for local hour changes and reusable terrain |
| Client computes terrain response per view | 2 to 9 s per view on a phone (0.3 s per 1024² JS FFT measured in a cloud container, about 7 per view); values shift with the view's edges | No |
| Server computes per model run, global | Tens of GB per run | No |
| WRF nest at 100 to 300 m | One or two ridges for a few case days | Calibration only |
| AI downscaler (SkySight's route) | Six figures of compute and CFD training data | Not now |

Offline packs grow by about 2.6× their terrain bytes in hilly ground if they
carry response tiles (measured on the spike area).

## Step 1 results

Measured 2026-12-17 on Mapterhorn pin `fa356a37` with
[report.py](../../apps/batch/src/ridge/report.py). Net climb is for a
30 km/h wind onto the face.

| Fixture | Cell | KB/km² | Net climb max | Finding |
|---|---|---|---|---|
| Massanutten, Virginia | 60 m | 0.27 | 3.2 m/s | Seam check within 1 step on every plane |
| Col de la Forclaz, Annecy | 53 m | 0.40 | 9.4 m/s, the w/U 1.27 clip | Seam check within 1 step; 12% of cells above w/U 0.6, where flow separates |
| Dunstable Downs, UK | 47 m | 0.24 | 1.0 m/s | 164 m of relief draws a narrow band |
| Torrey Pines cliff | 64 m | 0.16 | 2.7 m/s | Zoom 10 peak 0.87 × zoom 12: no finer coastal strip needed |
| Dune du Pilat | 55 m | 0.08 | 0.8 m/s | 0.94 × zoom 12 |
| Jockey's Ridge, 28 m dune | 62 m | — | — | Relief 27 m (28.5 m at zoom 12), under the 30 m cut; 50 m w/U peaks at 0.09 to 0.10, so it reads clear |
| Forest edge, Sorriso (GLO-30) | 75 m | 0.11 | none | Field and forest edges reach 50 m w/U 0.14, over the 0.10 review bar: the lowest band at 36 km/h |

- **View independence.** The first build removed a best-fit plane and cut
  wavelengths over 20 km; Alpine seams then differed by 3 steps. Removing a
  Gaussian background on a grid aligned to the global pixels brought every
  plane within 1 step; the seam test reproduces the first build's failure.
- **Bytes.** One deflate stream with a gradient predictor. Lossless WebP is
  15 to 28% smaller, but its values come back only through canvas readback,
  which private browsing in Safari, Firefox and Brave perturbs. A zoom 9 phone
  view touches about 15 tiles: 1.0 to 4.6 MB to fetch and 10.6 MB of codes in
  the worker.
- **Global.** 190,471 land tiles below 70°, 300 sampled across latitude band
  and relief class: 181,000 stored (95% interval 178,000 to 183,000),
  28 GB (26.8 to 29.6), 127 one-core hours (2.5 s per tile on a 2.1 GHz
  Xeon) plus reads. R2 storage is $0.42 a month at $0.015 per GB-month
  ($0.52 at 2027's $0.0185). The hours include terrain decode for tiles the
  report's cache dropped, so they err high. No sampled window had a missing tile beside land.
- **Format 2** (2026-12-18): 50 m planes, relief and RIX only. KB/km²:
  Massanutten 0.22, Forclaz 0.32, Dunstable 0.20, Torrey 0.13, Pilat 0.07,
  about a fifth under format 1, so the global estimate drops to about 23 GB.
  RIX across a half-tile seam agrees within 2 of 255 steps.
- **Sea.** Mapterhorn carries no bathymetry: the Torrey Pines and Pilat
  windows bottom out at −1 and −2 m, and open-ocean tiles are absent.
- **Licences.** All 151 sources in Mapterhorn's
  [attribution.json](https://download.mapterhorn.com/attribution.json) carry,
  by licence name, terms that allow derived data with attribution (CC BY,
  CC0, public domain, Etalab, DL-DE, open government licences, Copernicus).
  Japan's GSI tiles carry a Survey Act approval issued to Mapterhorn.
  Pending reuse clearance, [z11](../../apps/batch/src/ridge/detail.py) omits
  padded windows touching the rectangle around Japan and its outlying
  islands. This leaves parts of Korea, Taiwan and the Russian Far East
  at z10. The Field shows `© Mapterhorn`, as the basemap does.
- **Open for validation.** Steep Alpine faces exceed what linear theory can
  hold, so slope saturation is decided with physics validation, whose sites
  have gentler slopes, and with pilot truth. Canopy edges on GLO-30 farmland
  go to the same review. Sites under 30 m of relief read clear (owner decision 5).

## Physics validation results (Perdigão)

Data: NCAR EOL datasets 536.011 (ISFS 5-minute towers) and 536.085 (DLR
coplanar lidar, 25 days, 3 May to 12 June 2017), scored by
[validate_perdigao.py](../../apps/batch/src/ridge/validate_perdigao.py). The
lidars' plane runs 236°, across both ridges, so south-west winds (236° ± 30°,
at least 4 m/s) blow along it. Input wind: tower tse04 at 100 m on the
upwind crest, divided by the model's own crest speed-up there (1.43 for 236°),
because a forecast's wind carries no ridge speed-up. That factor is linear
theory's; the 30 m towers on the windward face (tse01, tse02) sit in forest
shear and cannot check it. Driving with the crest wind as measured instead
raises the windward bias by 0.3 to 0.8 m/s in neutral and unstable air (its
gates then admit different windows). Stability from the tower's 2 to
100 m potential temperature difference (±0.5 K); stable windows split at
Froude 1 (U / (N × 250 m)); windows missing a temperature are left out.
Ten-minute windows; each 100 m × 50 m box reads the median of every scan and
cell in it. Error bars are one standard error of day means: all qualifying
windows fall on 16 days, so windows are not independent.

**What can be measured.** The windward face sits where the two lidars' beams
run nearly parallel (they stand 411 m apart), so a single scan's w there is
off by 3.5 to 4 m/s, with tails to ±50 m/s. Box medians hold those tails and
agree with box means within the error bars; the tails skew slightly upward,
so if anything the median reads high. Capping |w| instead pulls every mean
toward 0 (a 6 m/s cap turns the 0.16 below into 0.03). The fixed 150 to 300 m bar, mean absolute error at most
0.3 m/s per window, cannot be scored: the window-mean noise floor is 2 to
3 m/s. Only means over many days can be read, and only large errors show.

| Windward face, upwind ridge | Days | Observed w/U | Model w/U |
|---|---|---|---|
| 50 to 150 m, neutral | 11 | 0.16 ± 0.07 | 0.30 |
| 50 to 150 m, unstable | 8 | 0.25 ± 0.29 | 0.29 |
| 50 to 150 m, stable, Froude < 1 | 7 | −0.16 ± 0.12 | 0.29 |
| 50 to 150 m, stable, Froude ≥ 1 | 7 | −0.01 ± 0.11 | 0.29 |
| 150 to 300 m, neutral | 11 | 0.03 ± 0.07 | 0.18 |
| 150 to 300 m, unstable | 8 | 0.06 ± 0.12 | 0.18 |

- **Lift is right in sign, at least about twice too strong.** In neutral air
  the model reads 1.8 to 1.95 times the lidar at 50 to 150 m (mean of ratios
  or ratio of means), two error bars apart. Most windows are light, 4 to
  6 m/s, and the data cannot yet tell whether the lift grows with wind as the
  model's does (slope 0.07 ± 0.2 per m/s against 0.30). If the linear crest speed-up is too
  large, the model is up to 4 times too strong. Unstable air is too noisy to
  say. The client scales rising air by steepness (owner decision 7); with
  one site and 11 days, pilot truth retunes that factor.
- **Alaiz bar (40 to 120 m): unscored, still open.** Perdigão cannot resolve
  the 0.1 m/s it asks for.
- **150 to 300 m: not demonstrated** (0.03 ± 0.07 against 0.18). The bar's
  fallback is taken: the card drops the top and the lee hatch moves to the
  50 m plane. An unverified top is worse for pilots than none.
- **Stable air: missed, at any Froude number.** No lift where the model puts
  0.29 × the wind, 2.7 to 3.6 error bars apart. These are inland night hours
  under a decoupled layer; stable onshore flow on coastal cliffs and dunes,
  a prime soaring case, is untested here and goes to pilot truth. The
  Field's rule: **Stability** above.
- **Sheltered second ridge: missed.** The inner ridge's windward face, 1.4 km
  behind the first crest, shows sink (−0.08 ± 0.03 × wind at 50 to 150 m,
  neutral) where the model shows +0.06: linear theory cannot see the
  valley's recirculation. The `ⓘ` help says a face close behind another
  ridge can read too kind.
- **Lee:** observed sink matches or exceeds the model in neutral and stable
  bins (−0.18 ± 0.23 against −0.12 at 50 to 150 m, neutral); unstable bins
  are too noisy. The Field hatches the wake without assigning a sink rate.
- **Lidar bias check.** Straight over the crest, where linear theory gives
  little w, the lidar agrees within one error bar in neutral air (0.12 ± 0.06
  against 0.08 at 50 to 150 m, 0.16 ± 0.10 against 0.07 at 150 to 300 m);
  unstable air reads 1.6 bars high at 50 to 150 m. A small upward lidar
  offset is not ruled out, and would make the windward overstatement larger.
- **Shipped planes against the float response** (format 2's 50 m planes,
  sampled bilinearly in this comparison): mean absolute difference 0.03 to
  0.06 m/s on the faces, up to 0.2 m/s straight over the crest, where w
  changes sign within a cell.
- The dataset report says both lidars sat on ridge tops; the files' own
  attributes and the uncertainty pattern put lidar 2 in the valley, 411 m
  from lidar 1, which this scoring follows. Towers projected on the plane
  confirm it (tse04 at −1,424 m, the upwind crest).

## Client v5 check

Compared all 40 z11 children of ten stored parents on the v2 terrain pin
using identical daylight wind lattices. The [renderer](../../apps/preview/src/features/ridge/ridge-render.ts)
kept every lee and unknown pixel. New local cliffs added 1,013 unknown cells
in the Forclaz parent and 56 in New Zealand. The Sorriso forest fixture
stayed clear at 9.9 m/s from 90°.

Peak net climb on the colour ramp within 2 km north, south, east and west of each
fixture, limited to the containing parent. Neutral air and 7 m/s wind.

| Site | From | z10 response (m/s) | z11 response (m/s) |
| --- | ---: | ---: | ---: |
| Perdigão | 236° | 1.41 | 1.53 |
| Forclaz | 270° | 2.51 | 2.51 |
| Torrey Pines | 270° | 1.86 | 2.47 |
| Dune du Pilat | 270° | 0.67 | 0.80 |

The coastal increase makes Torrey Pines a priority for [flight-track
validation](https://github.com/avlayers/av-layers/issues/1149).

## Client v4 check

Green Mountain, RRFS 2026-12-20 06Z f014, z12.02, 47.5172° N 121.6626° W.
The overview gave 35.7 km/h at 50 m. Its next cell east lacked 100 m
wind at all four native nodes. Detail gives 43.7 km/h and flags both sides
of the former climb / unknown boundary as too strong on phone and desktop.

## Client v3 checks

On production terrain `ridge-v2-fa356a37-20261219T0000Z`, with a uniform
7 m/s southerly wind, daylight and neutral air, the 4 km square around Daniels
(38.3105, −78.512) went from 0% to 18.2% visible climb and 69.9% to 19.5% lee.
The [Sorriso fixture](../../apps/batch/src/ridge/report.py) remained clear
at 9.9 m/s. These comparisons isolate the client rules.

At Woodstock launch (38.8706, −78.4500), RRFS 2026-12-20 06Z +38 h
gave 4.86 m/s from 298° at 50 m. The local response gave −0.02 m/s net.
The windward average gives +0.11 m/s at launch and +0.49 m/s about 120 m
northwest. The descent stays blank. This checks placement on one forecast.

On the [Perdigão lidar transect](https://www.pa.op.dlr.de/PERDIGAO2017/index.html),
decay from the crest intersected the ground before the valley floor.
With 7 m/s from 236°, decay from the foot keeps the lower inner slope
hatched to about 200 m southwest of lidar 1. Recirculation length varies
with wind and stability ([Menke et al.](https://acp.copernicus.org/articles/19/2713/2019/)).
The factor of five and the drop thresholds are working assumptions.

At Perdigão's RIX of 0.31, the neutral mean above gives 0.22 after scaling,
up from 0.16 with the original coefficient. The observed mean was 0.16 ± 0.07.
The stronger response risks overstating lift on rugged faces.
[Flight tracks](https://github.com/avlayers/av-layers/issues/1149) remain
the calibration check for lift and the warning thresholds.

## Validation before it ships

The original plan fixed these thresholds before the measurements.
[#1149](https://github.com/avlayers/av-layers/issues/1149) tracks the
flight-track study.

1. **Physics.** Alaiz (EVVE's ridge mast) and Perdigão (public double-ridge mast
   and lidar data), windward only, error in w/U binned by wind speed and
   stability. At 40 to 120 m: within 0.1 m/s of EVVE's published errors on
   Alaiz, and stable hours no more than 0.1 m/s worse than neutral ones, else
   the stability field is required. At 150 to 300 m: mean absolute error at
   most 0.3 m/s on Perdigão lidar; if missed, the card drops the top and the
   lee hatch moves to the 50 m plane.
2. **Pilot truth.** Straight ridge beats from flight tracks in non-convective
   hours, from own data (the OGN collector in the thermal hotspot plan; count
   its paraglider ridge flights first), topped up from owner or club logs. Hits:
   forecast net climb at or above 0 where pilots held height. False alarms:
   forecast at or above 0.5 m/s on a face pilots sled down that hour. Bar: catch
   at least 70%, false alarms at most 10%, on at least 100 beats.
   Pilot truth also checks the hatches pilots would argue with: the stable-air
   rule on glass-off evenings and stable onshore coastal days (and the hours
   with no stable-air class, which draw no inversion hatch); strong colour at
   30 to 36 km/h, where crest speed-up can blow a paraglider back (a strong
   band, or the too-strong test on crest wind, if beats show it); and gusty
   hours under 44 km/h (a gust-spread test, which the stars do not use
   either).
3. **Wind honesty.** Every result carries the forecast wind error at the nearest
   station, so each miss is labelled terrain or wind.

## Build order

The original sequence follows. The Field and point card have shipped.

1. **Spike, no UI.** Response tiles for six fixtures (Massanutten, an Alpine
   face, a small inland school hill, a forest edge on farmland, a coastal
   cliff, a coastal dune); bytes and build
   time with the relief plane; licence check; physics validation;
   view-independence test (same point, two tilings, same value, including a lee
   crossing a tile seam).
2. **Client Field, in Layers.** Wind multiply in a worker, hatches, key; then the
   Point Card line, before and after renders at 320 px and desktop, phone timing.
3. **Pilot truth study** to calibrate lift and shelter.
4. **Offline packs** carry response tiles ([#1008](https://github.com/avlayers/av-layers/issues/1008)).
5. **Only if validation asks:** crest speed-up planes for the
   wind hazard, a ridge band on the route profile, #332's launch verdict.

## Owner decisions

Decided by the owner on 2026-12-17:

1. **Dock.** Updated 2026-12-20. Dry top, Ridge, Convergence and Stars
   appear in that order. Dry climb moves to Layers and keeps `T`.
2. **Scope.** Coastal dunes and cliffs are in scope. The tiles cover all
   terrain, so coastal ridges get the Field like any other. The spike adds a
   coastal cliff and a dune fixture: if 60 m terrain or the 30 m relief cut
   loses them, coastal strips build from Mapterhorn's finer laser terrain
   where it exists, and pilot truth includes coastal beats.
3. **Offline.** Online first; packs carrying response tiles is
   [#1008](https://github.com/avlayers/av-layers/issues/1008).
4. **Priority.** P2 (Next).
5. **Small dunes.** Decided 2026-12-18: sites under 30 m of relief, such as
   Jockey's Ridge, read clear in v1, and the `ⓘ` says so; pilot truth on
   coastal beats decides whether a lower plane follows.

6. **Spend.** Approved 2026-12-17: "cost is fine", for the static tile job and
   storage (about $1 a month) and the optional WRF calibration nest. If the
   measured estimate exceeds twice that, it goes back to the owner.
   On 2026-12-20 the owner approved a production-only [z11 release](https://github.com/avlayers/av-layers/pull/1308)
   up to $100 for the build and $5/month in additional storage.
7. **Lift strength.** Decided 2026-12-18 after Perdigão read the model at
   about twice the lift: "why dont we fix it so its not over stated?", then
   "is this the best way to do it?". The original client used
   `exp(−2 × RIX)` and blanked RIX above 0.45. The one-site error bars
   allow coefficients of 0.8 to 3.8. [Client v3 checks](#client-v3-checks)
   cover the change to a gentler penalty and a local cliff test.

**Accepted risks**. Small wind turns can shift the wake edge within a block.
A second ridge can remain sheltered beyond the hatch.
Pilot tracks will test both the wake extent and the climb scale.

## Review

Depth: Deep, lenses: Forecaster, Pilot panel, Software engineer, Platform
architect, Steward. Five rounds; the first round's two blocks (air speed drawn
on the net-climb ramp) and later rounds' lee, height and hazard findings were
fixed; round five left nothing open.
