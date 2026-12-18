# Roadmap

Proposed work grouped by priority from the [issue convention](issues.md)
(`Now`: `P0`/`P1`, `Next`: `P2`, `Later`: `P3`) and judged against the roles
and review seams in [pilot workflows](pilots.md). GitHub issues own detailed
plans and checklists; shipped behaviour lives in [science](science.md),
[data](data.md), and [operations](operations.md).

## Now

### Launch blockers (`P0:launch-blocker`)

Live queue:
[`P0:launch-blocker`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP0%3Alaunch-blocker).

- **Deployment & domain routing** (`apps/preview`, `apps/api`):
  - Redirect apex `windmark.app` to `www` and verify on deploy
    ([#691](https://github.com/avlayers/av-layers/issues/691)).
- **Offline packs & airspace release** (`apps/preview`, `scripts/airspace`):
  - Require equipment-capable v2 airspace tiles for primary release
    ([#864](https://github.com/avlayers/av-layers/issues/864)).

### Pre-launch (`P1:pre-launch`)

Live queue:
[`P1:pre-launch`](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3AP1%3Apre-launch).

- **Meteorology, hazards & terrain reference** (`apps/preview`,
  `packages/windgram`, `packages/forecast`):
  - Surface dry RRFS lightning threat without a rain gate
    ([#575](https://github.com/avlayers/av-layers/issues/575)).
  - Remove stride aliasing in `terrainReference`
    ([#773](https://github.com/avlayers/av-layers/issues/773)).
- **Launches & Auto model selection** (`apps/preview`, `scripts/sites`):
  - Stop promoting unsuitable sectors to possible in the catalog
    ([#608](https://github.com/avlayers/av-layers/issues/608)).
- **Airspace, archive & health alerting** (`apps/preview`, `scripts/airspace`,
  `apps/archive`, `av-clock`):
  - Add dead-man heartbeat and independent health alerting
    ([#615](https://github.com/avlayers/av-layers/issues/615)).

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
- **Airspace, launches & offline packs** (`apps/preview`):
  - Airspace and sky coverage honesty follow-ups
    ([#405](https://github.com/avlayers/av-layers/issues/405)).
- **API, pipeline, archive & GFS outlook** (`apps/batch`, `apps/api`,
  `apps/archive`, `av-clock`):
  - GFS tail-shard terrain staging and earlier dispatch
    ([#334](https://github.com/avlayers/av-layers/issues/334)).
  - API, pipeline, perf, and CI follow-ups
    ([#401](https://github.com/avlayers/av-layers/issues/401),
    [#441](https://github.com/avlayers/av-layers/issues/441)).
- **Ridge lift Field** (`apps/preview`, `scripts`,
  [#995](https://github.com/avlayers/av-layers/issues/995),
  [#1008](https://github.com/avlayers/av-layers/issues/1008),
  [research](research/ridge-lift.md)): net ridge climb 50 m above the slope,
  inland and coastal, from static terrain-response tiles times the forecast
  wind, with lee, too-strong and unknown hatches. Ships online in Layers after
  physics validation, takes Climb's place in the dock after pilot truth;
  offline packs follow. Tile spend awaits an owner decision.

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
4. **Static terrain stays static**: time-invariant 90 m DEM properties and the
   ridge response tiles ([ADR 0009](decisions/0009-ridge-tiles-are-r2-objects.md))
   live in reusable `terrain/` assets or client shaders.
5. **Startup JS stays flat**: new diagnostics load as lazy chunks under
   [preview budgets](preview-performance.md) and
   [ADR 0002](decisions/0002-libraries-and-kept-infrastructure.md).
