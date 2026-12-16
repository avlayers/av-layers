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

Live queue:
[`P0:launch-blocker`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP0%3Alaunch-blocker).

- **Deployment & domain routing** (`apps/preview`, `apps/api`): redirect apex
  `windmark.app` to `www` and verify on deploy
  ([#691](https://github.com/avlayers/av-layers/issues/691)), and recover failed
  deployments by live ownership
  ([#860](https://github.com/avlayers/av-layers/issues/860)).
- **Route hazards & interval weather** (`apps/preview`, `packages/forecast`):
  keep parent and known hazards in route summaries
  ([#862](https://github.com/avlayers/av-layers/issues/862)), and apply interval
  weather to the occupied flight segment
  ([#863](https://github.com/avlayers/av-layers/issues/863)).
- **Offline packs & airspace release** (`apps/preview`, `scripts/airspace`):
  activate offline pack replacements only after per-hour and point checks
  ([#861](https://github.com/avlayers/av-layers/issues/861)), and require
  equipment-capable v2 airspace tiles for primary release
  ([#864](https://github.com/avlayers/av-layers/issues/864)).

### Pre-launch (`P1:pre-launch`)

Live queue:
[`P1:pre-launch`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP1%3Apre-launch).

- **Meteorology, hazards & terrain reference** (`apps/preview`,
  `packages/windgram`, `packages/forecast`): surface dry RRFS lightning threat
  without a rain gate
  ([#575](https://github.com/avlayers/av-layers/issues/575)), flag unknown
  clear-air ceiling through low stratus decks
  ([#576](https://github.com/avlayers/av-layers/issues/576)), propagate
  incomplete hazard checks into route and launches
  ([#577](https://github.com/avlayers/av-layers/issues/577)), remove stride
  aliasing in `terrainReference`
  ([#773](https://github.com/avlayers/av-layers/issues/773)), reconcile active
  model and launch peak net climb
  ([#865](https://github.com/avlayers/av-layers/issues/865)), expose incomplete
  neighborhood checks on regional grids
  ([#869](https://github.com/avlayers/av-layers/issues/869)), and resolve raw
  gust limits across interval and snapshot models
  ([#870](https://github.com/avlayers/av-layers/issues/870)).
- **Launches & Auto model selection** (`apps/preview`, `scripts/sites`): stop
  promoting unsuitable sectors to possible in the catalog
  ([#608](https://github.com/avlayers/av-layers/issues/608)), key Auto model
  candidates by advertised build
  ([#866](https://github.com/avlayers/av-layers/issues/866)), measure final
  evaluated fit and respect the viewport cache
  ([#867](https://github.com/avlayers/av-layers/issues/867)), and withhold green
  fit on discipline-excluded launches
  ([#868](https://github.com/avlayers/av-layers/issues/868)).
- **Glide, map UI & view navigation** (`apps/preview`): stop glide scrub jump
  and compact mobile glide layout
  ([#849](https://github.com/avlayers/av-layers/issues/849)), lock point card
  height and compact vertical layout
  ([#850](https://github.com/avlayers/av-layers/issues/850)), dock desktop
  windgram above the timeline and hide the layer bar
  ([#851](https://github.com/avlayers/av-layers/issues/851)), expand the glide
  grid dynamically for long glides
  ([#852](https://github.com/avlayers/av-layers/issues/852)), smooth glide paths
  with terrain-safe string-pulling
  ([#853](https://github.com/avlayers/av-layers/issues/853)), unify view
  navigation, back button, and browser history
  ([#854](https://github.com/avlayers/av-layers/issues/854)), and guard missing
  controls, terrain row bounds, and worker lifecycle in glide
  ([#855](https://github.com/avlayers/av-layers/issues/855)).
- **Airspace, archive & health alerting** (`apps/preview`, `scripts/airspace`,
  `apps/archive`, `av-clock`): reconcile NZC776 Fiordland CFZ Class B
  classification ([#580](https://github.com/avlayers/av-layers/issues/580)), add
  dead-man heartbeat and independent health alerting
  ([#615](https://github.com/avlayers/av-layers/issues/615)), and stop masking
  non-transient archive errors and surface checkpoint limits
  ([#856](https://github.com/avlayers/av-layers/issues/856)).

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
  `packages/forecast`, `packages/windgram`): Route Planner delayed-launch
  sensitivity and audit follow-ups
  ([#398](https://github.com/avlayers/av-layers/issues/398)), PointCard vs Point
  Details wind alignment and stored Bowen/shear/lee-sink surfacing
  ([#440](https://github.com/avlayers/av-layers/issues/440)), and
  disagreement-first model comparison
  ([#612](https://github.com/avlayers/av-layers/issues/612)).
- **Airspace, launches & offline packs** (`apps/preview`): airspace and sky
  coverage honesty follow-ups
  ([#405](https://github.com/avlayers/av-layers/issues/405)), LaunchPage shared
  forecast controller
  ([#605](https://github.com/avlayers/av-layers/issues/605)), and iOS offline
  pack warnings
  ([#613](https://github.com/avlayers/av-layers/issues/613)).
- **API, pipeline, archive & GFS outlook** (`apps/batch`, `apps/api`,
  `apps/archive`, `av-clock`): GFS tail-shard terrain staging and earlier
  dispatch ([#334](https://github.com/avlayers/av-layers/issues/334)), Dec 13
  API, pipeline and release follow-ups
  ([#401](https://github.com/avlayers/av-layers/issues/401), split perf and CI
  items in [#441](https://github.com/avlayers/av-layers/issues/441)), and
  persisting the last compacted archive date beyond yesterday
  ([#871](https://github.com/avlayers/av-layers/issues/871)).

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
