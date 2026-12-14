# Roadmap

Proposed work, grouped by priority from the [issue convention](issues.md)
(`Now` holds `P0:launch-blocker` and `P1:pre-launch`, `Next` holds
`P2:post-launch`, `Later` holds `P3:later`). Each item names its owner area and
GitHub issues; the issues hold plans and checklists, and merged pull requests
hold the history. Shipped behaviour lives in [science](science.md),
[data](data.md), [operations](operations.md) and the code they link; live
applications are in [deployments](status.md). New models and layers follow
[extensions](extensions.md).

## Now

### Launch blockers (`P0:launch-blocker`)

- **Route planner safety & profile accuracy** (`apps/preview`,
  `packages/windgram`): honor a low drawn crux in the route summary
  ([#462](https://github.com/avlayers/av-layers/issues/462)), retain turnpoint
  hazards in the selected route profile
  ([#463](https://github.com/avlayers/av-layers/issues/463)), and withhold
  arrival when retimed winds fail progress
  ([#464](https://github.com/avlayers/av-layers/issues/464)).
- **Launch fit & PointCard wind basis** (`apps/preview`,
  [#465](https://github.com/avlayers/av-layers/issues/465)): reconcile launch
  fit and PointCard wind basis.

### Pre-launch (`P1:pre-launch`)

- **Route planner & airspace** (`apps/preview`, `packages/windgram`): redesign
  route profile airspace for clear conflict cues
  ([#448](https://github.com/avlayers/av-layers/issues/448)); fix calm wind
  distance in `legWinds`
  ([#466](https://github.com/avlayers/av-layers/issues/466)), stall priority
  over unreached still-air hazards
  ([#467](https://github.com/avlayers/av-layers/issues/467)), supported
  departures inside three-hour steps
  ([#468](https://github.com/avlayers/av-layers/issues/468)), star-rating
  low-cloud cap in route condition
  ([#474](https://github.com/avlayers/av-layers/issues/474)), and offline
  elevation, auto SSS gates and `.cup` duplicates
  ([#483](https://github.com/avlayers/av-layers/issues/483)).
- **Mountain wind & meteorological consistency** (`apps/batch`, `apps/preview`,
  `packages/windgram`): fix mountain wind elevation in route barbs and
  `WindDataSource.sampleLaunch()`
  ([#437](https://github.com/avlayers/av-layers/issues/437)), keep observed
  in-column wind hazards across band gaps
  ([#472](https://github.com/avlayers/av-layers/issues/472)), and use surface
  LCL consistently for Windgram cumulus
  ([#473](https://github.com/avlayers/av-layers/issues/473)).
- **Offline pack reliability** (`apps/preview`): include the selected host
  frame in late pack downloads
  ([#469](https://github.com/avlayers/av-layers/issues/469)) and fail pack save
  when required static assets 404
  ([#470](https://github.com/avlayers/av-layers/issues/470)).
- **Pipeline & lift raster retirement** (`apps/batch`, `apps/api`):
  reject expired cycles in `planForecast` before fan-out
  ([#475](https://github.com/avlayers/av-layers/issues/475)). Batch stopped
  writing lift palette `.pmtiles` in
  [#310](https://github.com/avlayers/av-layers/issues/310); legacy reader and
  tile-route deletion follows in
  [#478](https://github.com/avlayers/av-layers/issues/478).

## Next

- **Finish retiring the lift palette raster** (`apps/preview`, `apps/api`,
  [#478](https://github.com/avlayers/av-layers/issues/478)): delete the legacy
  lift raster reader, tile routes and dependencies after the last raster build
  expires (follows [#310](https://github.com/avlayers/av-layers/issues/310)),
  record the bytes recovered, and supersede
  [ADR 0004](decisions/0004-raster-stays-on-maplibre.md).
- **Flight-day observations & live stations** (`apps/preview`, `av-stations`,
  [#299](https://github.com/avlayers/av-layers/issues/299),
  [#446](https://github.com/avlayers/av-layers/issues/446)): live stations from
  `av-stations` with SkySight-style present-time map icons
  ([#446](https://github.com/avlayers/av-layers/issues/446); depends on
  `av-stations` [#19](https://github.com/avlayers/av-stations/issues/19)), observed-minus-model
  deltas on the Point Card and Sounding, radiosondes, `-3 h..0 h` radar and
  satellite scrub, and foehn `ΔP` monitors.
- **Map layers, relief & global search** (`apps/preview`): high-resolution and
  seasonal satellite imagery map layer
  ([#495](https://github.com/avlayers/av-layers/issues/495)), hi-res relief
  under forecast layers and DEM seam handling
  ([#461](https://github.com/avlayers/av-layers/issues/461)), instant global
  address and place search
  ([#445](https://github.com/avlayers/av-layers/issues/445)), and local town
  rows, offline coordinates and typo matching
  ([#482](https://github.com/avlayers/av-layers/issues/482)).
- **Meteorology, model comparison & route follow-ups** (`apps/preview`,
  `packages/forecast`, `packages/windgram`): parent-model hazards beside nested
  WRF ([#391](https://github.com/avlayers/av-layers/issues/391)), Route Planner
  delayed-launch sensitivity and audit follow-ups
  ([#398](https://github.com/avlayers/av-layers/issues/398)), PointCard vs Point
  Details wind alignment and stored Bowen/shear/lee-sink surfacing
  ([#440](https://github.com/avlayers/av-layers/issues/440)),
  `belowGroundBridgeExceeded` `/profile` flag and core-box seam feathering
  ([#442](https://github.com/avlayers/av-layers/issues/442)), same-hour view
  and lineage in Models compare
  ([#488](https://github.com/avlayers/av-layers/issues/488)), LCL cap on peak
  climb across PointCard, Compare and Route
  ([#486](https://github.com/avlayers/av-layers/issues/486)), and storm-bolt
  gating in Meteogram
  ([#485](https://github.com/avlayers/av-layers/issues/485)).
- **Airspace, launch polish & UI links** (`apps/preview`): airspace and sky
  coverage honesty follow-ups
  ([#405](https://github.com/avlayers/av-layers/issues/405)), launch polish
  follow-ups ([#407](https://github.com/avlayers/av-layers/issues/407)), neutral
  `Check` label for shared launch rings
  ([#479](https://github.com/avlayers/av-layers/issues/479)), target level and
  UTC hour on external links
  ([#487](https://github.com/avlayers/av-layers/issues/487)), scoped query
  parameters in About report links
  ([#489](https://github.com/avlayers/av-layers/issues/489)), and offline model
  badge / `lateRun` checks
  ([#484](https://github.com/avlayers/av-layers/issues/484)).
- **API, pipeline, performance & GFS outlook** (`apps/batch`, `apps/api`,
  `av-clock`): GFS tail-shard terrain staging and earlier dispatch
  ([#334](https://github.com/avlayers/av-layers/issues/334); outlook change
  marker shipped in [#352](https://github.com/avlayers/av-layers/pull/352)),
  Dec 13 API, pipeline and release follow-ups
  ([#401](https://github.com/avlayers/av-layers/issues/401), split perf and CI
  items in [#441](https://github.com/avlayers/av-layers/issues/441)),
  `390×844` compact-viewport smoke check in CI
  ([#481](https://github.com/avlayers/av-layers/issues/481)), active
  `latestBuildId` retention in wind-series cleanup
  ([#480](https://github.com/avlayers/av-layers/issues/480)), and isolated
  `maintenance.yml` rollback concurrency
  ([#493](https://github.com/avlayers/av-layers/issues/493)).

## Later

- **Ridge soaring at ridge and coastal launches** (`apps/preview` sites,
  [#332](https://github.com/avlayers/av-layers/issues/332)), parked 2026-12-10:
  a soarable tier in launch fit needs a past-season check against crest wind
  before it can ship (under 5% soarable on blown-out days, at least 70% of
  in-range on-slope days caught), and no in-scope ridge has a public crest
  station with history. The rule and a dispatch-only hindcast job wait on branch
  `claude/ridge-rule`. Lift strength, a ridge map and mountain faces stay out of
  scope.
- **Surface physics & forecast derivation research** (`@av/forecast`,
  `@av/soaring`, `@av/solar`,
  [#336](https://github.com/avlayers/av-layers/issues/336),
  [#333](https://github.com/avlayers/av-layers/issues/333),
  [#400](https://github.com/avlayers/av-layers/issues/400)): land/water donor
  partitioning from each model's static land fraction, fine-scale snow cover,
  and sub-grid slope solar incidence from the `90 m` DEM, alongside
  research-gated Dec 13 forecast derivation follow-ups
  ([#400](https://github.com/avlayers/av-layers/issues/400)). Each needs a
  real-data study and a frozen replay case before it changes published lift. A
  fine `w*` for every climb readout
  ([#333](https://github.com/avlayers/av-layers/issues/333)) waits on the same
  study and ships as a published field with slope solar.
- **Regional and convection-permitting models** (`models.json`,
  [`split-grib`](../apps/batch/src/split-grib/README.md),
  [#298](https://github.com/avlayers/av-layers/issues/298)): `icon-za` for
  Southern Africa (`0.125° → 1.3 km`), DWD ICON-D2 (`2.2 km`, `48 h`) and
  MeteoSwiss ICON-CH1/CH2 (`1 km`, `33 h`; `2.1 km`, `120 h`).
- **Mountain wave** (`av-wrf`, `apps/api`, `apps/preview`,
  [#337](https://github.com/avlayers/av-layers/issues/337)): twice-daily
  `av-wrf` runs and deeper vertical export (`av-wrf`
  [#38](https://github.com/avlayers/av-wrf/issues/38); `50 hPa` top and upper
  damping already run on `av-wrf` `main`), then a bounded `/transect` reader and
  a Route Planner mode plotting isentropes and `w` across barriers. Lee rotor
  hazard follows the wave domains.
- **Archive, calibration and open API** (`apps/archive`, `apps/batch`, `apps/api`,
  [#300](https://github.com/avlayers/av-layers/issues/300)): the immutable
  capture foundation in [`apps/archive`](../apps/archive/src/cli.ts) (publication
  ledger drain, rights-cleared roster and as-issued matchup join, regional WRF
  full-grid archive and clean-room restore, native profile extraction, Morton
  compaction, off-burst [`forecast-archive.yml`](../.github/workflows/forecast-archive.yml),
  and spatial/temporal holdout splits) feeds MOS bias calibration (`#300`), the
  14–30 day `av-wrf#44` gust study, `.igc` replay, and a documented public JSON
  API with an embeddable launch card and scheduled `av-clock` club digests.
- **Low-priority cleanup** (`apps/api`, `apps/preview`): preserve single-donor
  cloud flags in `/profile`
  ([#492](https://github.com/avlayers/av-layers/issues/492)) and sweep
  unreferenced offline point keys on shared builds
  ([#491](https://github.com/avlayers/av-layers/issues/491)).

## Constraints

For contributors: every item holds these budgets.

1. **Sample flags are full.** Every bit of the scalar sample `flags` byte is
   assigned in [`layers.ts`](../packages/contracts/src/layers.ts). New
   diagnostic or provenance flags ride on `/profile` metadata or a dedicated
   channel.
2. **Map-data field slots are bounded.** A numeric map frame
   ([`wind-data.ts`](../packages/contracts/src/wind-data.ts)) has a fixed number
   of field slots and a per-frame descriptor size cap. A new map field takes a
   slot and must keep dense GFS frames under the cap.
3. **`apps/api` serves immutable builds.** It holds the bundle and memory
   envelope in [serving budgets](serving-budgets.md). Live observations, nowcasts
   and airspace go to a separate Worker and static assets, and never change a
   published build, a `?run=` link or an
   [offline pack](decisions/0006-service-worker.md).
4. **Static terrain stays static.** Time-invariant `90 m` DEM properties live in
   reusable `terrain/` assets or client shaders, never in per-run artifacts.
5. **Startup JS stays flat.** New diagnostics mount in existing surfaces
   (Windgram tabs, [Route Planner](decisions/0005-route-editor-is-custom.md)
   modes, `⋯`) as lazy chunks, under the
   [preview budgets](preview-performance.md) and
   [ADR 0002](decisions/0002-libraries-and-kept-infrastructure.md).
