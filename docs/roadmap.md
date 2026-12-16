# Roadmap

Proposed work grouped by priority from the [issue convention](issues.md)
(`Now`: `P0`/`P1`, `Next`: `P2`, `Later`: `P3`). GitHub issues own detailed
plans and checklists; shipped behaviour lives in [science](science.md),
[data](data.md), and [operations](operations.md).

## Now

### Launch blockers (`P0:launch-blocker`)

Live queue:
[`P0:launch-blocker`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP0%3Alaunch-blocker).

- **Deployment & domain routing** (`apps/preview`, `apps/api`):
  - Redirect apex `windmark.app` to `www` and verify on deploy
    ([#691](https://github.com/avlayers/av-layers/issues/691)).
  - Recover failed deployments by live ownership
    ([#860](https://github.com/avlayers/av-layers/issues/860)).
- **Route hazards & interval weather** (`apps/preview`, `packages/forecast`):
  - Keep parent and known hazards in route summaries
    ([#862](https://github.com/avlayers/av-layers/issues/862)).
  - Apply interval weather to the occupied flight segment
    ([#863](https://github.com/avlayers/av-layers/issues/863)).
- **Offline packs & airspace release** (`apps/preview`, `scripts/airspace`):
  - Activate offline pack replacements only after per-hour and point checks
    ([#861](https://github.com/avlayers/av-layers/issues/861)).
  - Require equipment-capable v2 airspace tiles for primary release
    ([#864](https://github.com/avlayers/av-layers/issues/864)).

### Pre-launch (`P1:pre-launch`)

Live queue:
[`P1:pre-launch`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP1%3Apre-launch).

- **Meteorology, hazards & terrain reference** (`apps/preview`,
  `packages/windgram`, `packages/forecast`):
  - Surface dry RRFS lightning threat without a rain gate
    ([#575](https://github.com/avlayers/av-layers/issues/575)).
  - Flag unknown clear-air ceiling through low stratus decks
    ([#576](https://github.com/avlayers/av-layers/issues/576)).
  - Propagate incomplete hazard checks into route and launches
    ([#577](https://github.com/avlayers/av-layers/issues/577)).
  - Remove stride aliasing in `terrainReference`
    ([#773](https://github.com/avlayers/av-layers/issues/773)).
  - Reconcile active model and launch peak net climb
    ([#865](https://github.com/avlayers/av-layers/issues/865)).
  - Expose incomplete neighborhood checks on regional grids
    ([#869](https://github.com/avlayers/av-layers/issues/869)).
  - Resolve raw gust limits across interval and snapshot models
    ([#870](https://github.com/avlayers/av-layers/issues/870)).
- **Launches & Auto model selection** (`apps/preview`, `scripts/sites`):
  - Stop promoting unsuitable sectors to possible in the catalog
    ([#608](https://github.com/avlayers/av-layers/issues/608)).
  - Key Auto model candidates by advertised build
    ([#866](https://github.com/avlayers/av-layers/issues/866)).
  - Measure final evaluated fit and respect the viewport cache
    ([#867](https://github.com/avlayers/av-layers/issues/867)).
  - Withhold green fit on discipline-excluded launches
    ([#868](https://github.com/avlayers/av-layers/issues/868)).
- **Glide, map UI & view navigation** (`apps/preview`):
  - Stop glide scrub jump and compact mobile glide layout
    ([#849](https://github.com/avlayers/av-layers/issues/849)).
  - Lock point card height and compact vertical layout
    ([#850](https://github.com/avlayers/av-layers/issues/850)).
  - Dock desktop Windgram above timeline and hide layer bar
    ([#851](https://github.com/avlayers/av-layers/issues/851)).
  - Expand glide grid dynamically for long glides
    ([#852](https://github.com/avlayers/av-layers/issues/852)).
  - Smooth glide paths with terrain-safe string-pulling
    ([#853](https://github.com/avlayers/av-layers/issues/853)).
  - Unify view navigation, back button, and browser history
    ([#854](https://github.com/avlayers/av-layers/issues/854)).
  - Guard missing controls, terrain row bounds, and worker lifecycle in glide
    ([#855](https://github.com/avlayers/av-layers/issues/855)).
- **Airspace, archive & health alerting** (`apps/preview`, `scripts/airspace`,
  `apps/archive`, `av-clock`):
  - Reconcile NZC776 Fiordland CFZ Class B classification
    ([#580](https://github.com/avlayers/av-layers/issues/580)).
  - Add dead-man heartbeat and independent health alerting
    ([#615](https://github.com/avlayers/av-layers/issues/615)).
  - Stop masking non-transient archive errors and surface checkpoint limits
    ([#856](https://github.com/avlayers/av-layers/issues/856)).

## Next

Live queue:
[`P2:post-launch`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP2%3Apost-launch).

- **Retire legacy lift raster** (`apps/preview`, `apps/api`,
  [#478](https://github.com/avlayers/av-layers/issues/478)): delete legacy
  raster reader, `/tiles/` routes, and dependencies once retained builds and the
  6-day offline pack window expire; supersede
  [ADR 0004](decisions/0004-raster-stays-on-maplibre.md).
- **Flight-day observations & live stations** (`apps/preview`, `av-stations`,
  [#299](https://github.com/avlayers/av-layers/issues/299),
  [#446](https://github.com/avlayers/av-layers/issues/446)): live stations,
  observed-minus-model deltas on Point Card and Sounding, radiosondes,
  `-3 h..0 h` radar/satellite scrub, and foehn `ΔP` monitors.
- **Map layers & global search** (`apps/preview`):
  - High-resolution/seasonal satellite imagery layer
    ([#495](https://github.com/avlayers/av-layers/issues/495)).
  - Instant global address and place search
    ([#445](https://github.com/avlayers/av-layers/issues/445)).
  - Clear first-visit example area and tomorrow target labeling
    ([#610](https://github.com/avlayers/av-layers/issues/610)).
- **Meteorology, model comparison & route follow-ups** (`apps/preview`,
  `packages/forecast`, `packages/windgram`):
  - Route Planner delayed-launch sensitivity and audit follow-ups
    ([#398](https://github.com/avlayers/av-layers/issues/398)).
  - Point Card vs Point Details wind alignment and stored Bowen/shear/lee-sink
    ([#440](https://github.com/avlayers/av-layers/issues/440)).
  - Disagreement-first model comparison
    ([#612](https://github.com/avlayers/av-layers/issues/612)).
- **Airspace, launches & offline packs** (`apps/preview`):
  - Airspace and sky coverage honesty follow-ups
    ([#405](https://github.com/avlayers/av-layers/issues/405)).
  - LaunchPage shared controller and tests
    ([#605](https://github.com/avlayers/av-layers/issues/605),
    [#607](https://github.com/avlayers/av-layers/issues/607)).
  - iOS offline warnings
    ([#613](https://github.com/avlayers/av-layers/issues/613)).
- **API, pipeline, archive & GFS outlook** (`apps/batch`, `apps/api`,
  `apps/archive`, `av-clock`):
  - GFS tail-shard terrain staging and earlier dispatch
    ([#334](https://github.com/avlayers/av-layers/issues/334)).
  - API, pipeline, perf, and CI follow-ups
    ([#401](https://github.com/avlayers/av-layers/issues/401),
    [#441](https://github.com/avlayers/av-layers/issues/441)).
  - Persist last compacted archive date beyond yesterday
    ([#871](https://github.com/avlayers/av-layers/issues/871)).

## Later

Live queue:
[`P3:later`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP3%3Alater).

- **Ridge soaring** (`apps/preview`,
  [#332](https://github.com/avlayers/av-layers/issues/332)): coastal ICON-EU
  launches carry a soarable tier for the first 12 h, gated on airport and tide
  station wind to the owner's coastal bar of 2026-12-11 (season 2: 0/689
  blown-out days marked, 62.4% recall, 8.9% bad hours). Inland crests, other
  models and the original >= 70% recall bar still wait on crest-station
  history (harness on `claude/ridge-rule-v5`).
- **Surface physics & derivation research** (`@av/forecast`, `@av/soaring`,
  `@av/solar`, [#336](https://github.com/avlayers/av-layers/issues/336),
  [#333](https://github.com/avlayers/av-layers/issues/333),
  [#400](https://github.com/avlayers/av-layers/issues/400)): land/water donor
  partitioning, fine snow cover, sub-grid slope solar incidence, and fine `w*`
  (gated on real-data study and frozen replay).
- **Regional models** (`models.json`,
  [split-grib](../apps/batch/src/split-grib/README.md),
  [#298](https://github.com/avlayers/av-layers/issues/298)): `icon-za`
  (Southern Africa), DWD ICON-D2 (2.2 km), and MeteoSwiss ICON-CH1/CH2.
- **Mountain wave** (`av-wrf`, `apps/api`, `apps/preview`,
  [#337](https://github.com/avlayers/av-layers/issues/337)): twice-daily
  `av-wrf` runs, deeper vertical export (`av-wrf#38`), `/transect` reader,
  isentrope/wave Route Planner mode, and lee-rotor hazards.
- **Archive, calibration & open API** (`apps/archive`, `apps/batch`, `apps/api`,
  [#300](https://github.com/avlayers/av-layers/issues/300)): MOS bias
  calibration, `av-wrf#44` gust study, `.igc` replay, public JSON API,
  embeddable launch card, and `av-clock` club digests.

## Constraints

1. **Sample flags are full**: all bits in
   [`layers.ts`](../packages/contracts/src/layers.ts) are assigned; new flags go
   on `/profile` metadata or a dedicated channel.
2. **Map-data field slots are bounded**: new map fields must keep dense GFS
   frames within the descriptor cap
   ([`wind-data.ts`](../packages/contracts/src/wind-data.ts)).
3. **`apps/api` serves immutable builds**: live observations, nowcasts, and
   airspace use separate Workers or static assets and never mutate published
   builds, `?run=` links, or [offline packs](decisions/0006-service-worker.md).
4. **Static terrain stays static**: time-invariant 90 m DEM properties live in
   reusable `terrain/` assets or client shaders.
5. **Startup JS stays flat**: new diagnostics load as lazy chunks under
   [preview budgets](preview-performance.md) and
   [ADR 0002](decisions/0002-libraries-and-kept-infrastructure.md).
