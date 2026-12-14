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

- No open launch blockers; check the live
  [`P0:launch-blocker` queue](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP0%3Alaunch-blocker).

### Pre-launch (`P1:pre-launch`)

Live queue:
[`P1:pre-launch`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP1%3Apre-launch).

- **Meteorology, route & launch hazards** (`apps/preview`, `packages/windgram`,
  `packages/forecast`): surface dry RRFS lightning threat without a rain gate
  ([#575](https://github.com/avlayers/av-layers/issues/575)), flag unknown
  clear-air ceiling through low stratus decks
  ([#576](https://github.com/avlayers/av-layers/issues/576)), propagate
  incomplete hazard checks into route and launches
  ([#577](https://github.com/avlayers/av-layers/issues/577)), and require known
  gust and clear weather for green launch fit
  ([#578](https://github.com/avlayers/av-layers/issues/578)).
- **Airspace classification** (`apps/preview`, `scripts/airspace`): separate
  RMZ and TMZ equipment zones from flight limits
  ([#579](https://github.com/avlayers/av-layers/issues/579)) and reconcile
  NZC776 Fiordland CFZ Class B classification
  ([#580](https://github.com/avlayers/av-layers/issues/580)).
- **Publication safety** (`apps/batch`, `apps/api`): probe immutable builds
  pre-commit and roll back on failure
  ([#582](https://github.com/avlayers/av-layers/issues/582)).

## Next

Live queue:
[`P2:post-launch`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP2%3Apost-launch).

- **Finish retiring the lift palette raster** (`apps/preview`, `apps/api`,
  [#478](https://github.com/avlayers/av-layers/issues/478)): delete the legacy
  lift raster reader, tile routes and dependencies after retained raster builds
  and the 6-day offline pack window expire, record the bytes recovered, and
  supersede [ADR 0004](decisions/0004-raster-stays-on-maplibre.md).
- **Flight-day observations & live stations** (`apps/preview`, `av-stations`,
  [#299](https://github.com/avlayers/av-layers/issues/299),
  [#446](https://github.com/avlayers/av-layers/issues/446)): live stations from
  `av-stations` with SkySight-style present-time map icons
  ([#446](https://github.com/avlayers/av-layers/issues/446)), observed-minus-model
  deltas on the Point Card and Sounding, radiosondes, `-3 h..0 h` radar and
  satellite scrub, and foehn `ΔP` monitors.
- **Map layers & global search** (`apps/preview`): high-resolution and seasonal
  satellite imagery map layer
  ([#495](https://github.com/avlayers/av-layers/issues/495)), instant global
  address and place search
  ([#445](https://github.com/avlayers/av-layers/issues/445)), and clear
  first-visit example area and tomorrow target labeling
  ([#610](https://github.com/avlayers/av-layers/issues/610)).
- **Meteorology, model comparison & route follow-ups** (`apps/preview`,
  `packages/forecast`, `packages/windgram`): parent-model hazards beside nested
  WRF ([#391](https://github.com/avlayers/av-layers/issues/391)), Route Planner
  delayed-launch sensitivity and audit follow-ups
  ([#398](https://github.com/avlayers/av-layers/issues/398)), PointCard vs Point
  Details wind alignment and stored Bowen/shear/lee-sink surfacing
  ([#440](https://github.com/avlayers/av-layers/issues/440)), donor-weight
  gating for local OD on routes
  ([#586](https://github.com/avlayers/av-layers/issues/586)), unified site-day
  solar bounds and comparison hour range
  ([#606](https://github.com/avlayers/av-layers/issues/606)), aligned launch
  altitude and climb labels
  ([#609](https://github.com/avlayers/av-layers/issues/609)), cell-aligned cloud
  sampling ([#611](https://github.com/avlayers/av-layers/issues/611)), and
  disagreement-first model comparison
  ([#612](https://github.com/avlayers/av-layers/issues/612)).
- **Airspace, launches & offline packs** (`apps/preview`): airspace and sky
  coverage honesty follow-ups
  ([#405](https://github.com/avlayers/av-layers/issues/405)), LaunchPage shared
  controller, tests and unsuitable-sector handling
  ([#605](https://github.com/avlayers/av-layers/issues/605),
  [#607](https://github.com/avlayers/av-layers/issues/607),
  [#608](https://github.com/avlayers/av-layers/issues/608)), and offline space
  accounting, iOS warnings and held Windgram fallback
  ([#600](https://github.com/avlayers/av-layers/issues/600),
  [#613](https://github.com/avlayers/av-layers/issues/613),
  [#614](https://github.com/avlayers/av-layers/issues/614)).
- **API, pipeline, performance & GFS outlook** (`apps/batch`, `apps/api`,
  `av-clock`): GFS tail-shard terrain staging and earlier dispatch
  ([#334](https://github.com/avlayers/av-layers/issues/334)), Dec 13 API,
  pipeline and release follow-ups
  ([#401](https://github.com/avlayers/av-layers/issues/401), split perf and CI
  items in [#441](https://github.com/avlayers/av-layers/issues/441)), dead-man
  heartbeat alerting
  ([#615](https://github.com/avlayers/av-layers/issues/615)), Pages rollback and
  older-shell compatibility checks
  ([#616](https://github.com/avlayers/av-layers/issues/616)), and staging health
  enrollment alignment for WRF feeds
  ([#617](https://github.com/avlayers/av-layers/issues/617)).

## Later

Live queue:
[`P3:later`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP3%3Alater).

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
