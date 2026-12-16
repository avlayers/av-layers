# Roadmap

Proposed work grouped by priority from the [issue convention](issues.md)
(`Now`: `P0`/`P1`, `Next`: `P2`, `Later`: `P3`). GitHub issues own detailed
plans and checklists; shipped behaviour lives in [science](science.md),
[data](data.md), and [operations](operations.md).

## Now

### Launch blockers (`P0:launch-blocker`)

- No open launch blockers; check the live
  [`P0:launch-blocker` queue](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP0%3Alaunch-blocker).

### Pre-launch (`P1:pre-launch`)

Live queue:
[`P1:pre-launch`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP1%3Apre-launch).

- **Meteorology, route & launch hazards** (`apps/preview`, `packages/windgram`,
  `packages/forecast`):
  - Surface dry RRFS lightning threat without a rain gate
    ([#575](https://github.com/avlayers/av-layers/issues/575)).
  - Flag unknown clear-air ceiling through low stratus decks
    ([#576](https://github.com/avlayers/av-layers/issues/576)).
  - Propagate incomplete hazard checks into route and launches
    ([#577](https://github.com/avlayers/av-layers/issues/577)).
- **Airspace classification** (`apps/preview`, `scripts/airspace`):
  - Reconcile NZC776 Fiordland CFZ Class B classification
    ([#580](https://github.com/avlayers/av-layers/issues/580)).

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
  - LaunchPage shared controller, tests, and unsuitable-sector handling
    ([#605](https://github.com/avlayers/av-layers/issues/605),
    [#607](https://github.com/avlayers/av-layers/issues/607),
    [#608](https://github.com/avlayers/av-layers/issues/608)).
  - iOS offline warnings
    ([#613](https://github.com/avlayers/av-layers/issues/613)).
- **API, pipeline & GFS outlook** (`apps/batch`, `apps/api`, `av-clock`):
  - GFS tail-shard terrain staging and earlier dispatch
    ([#334](https://github.com/avlayers/av-layers/issues/334)).
  - API, pipeline, perf, and CI follow-ups
    ([#401](https://github.com/avlayers/av-layers/issues/401),
    [#441](https://github.com/avlayers/av-layers/issues/441)).
  - Dead-man heartbeat alerting
    ([#615](https://github.com/avlayers/av-layers/issues/615)).

## Later

Live queue:
[`P3:later`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP3%3Alater).

- **Ridge soaring** (`apps/preview`,
  [#332](https://github.com/avlayers/av-layers/issues/332), parked 2026-12-10):
  soarable launch-fit tier waits on crest-station history validation (< 5%
  false positives on blown-out days, >= 70% recall on soarable days; WIP on
  `claude/ridge-rule`).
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
