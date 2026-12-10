# Roadmap

Proposed work, in order. Each item names its owner area and its issue; the issue
holds the plan and the checklist, and merged pull requests hold the history.
Shipped behaviour lives in [science](science.md), [data](data.md),
[operations](operations.md) and the code they link; live applications are in
[deployments](status.md). New models and layers follow
[extensions](extensions.md).

## Now

- **Retire the lift palette raster** (`apps/preview`, `apps/batch`, `apps/api`,
  [#310](https://github.com/avlayers/av-layers/issues/310)): the client already
  reads builds without lift rasters. Next, a CPU fallback colours lift on
  devices whose WebGL2 shader fails, and the shared modules leave
  `features/raster/` (target 2026-12-15). Then batch stops publishing lift
  `.pmtiles` once old-client and fallback telemetry pass their gates (target
  2027-01-05), and the raster code, routes and dependencies go after the last
  raster build expires (target 2027-01-11). Record the bytes recovered and
  supersede [ADR 0004](decisions/0004-raster-stays-on-maplibre.md).
- **Serve the last GFS build through an outage** (`apps/api`, `@av/client`,
  [#331](https://github.com/avlayers/av-layers/issues/331)): GFS goes dark when its upstream or runners stop for two days. The API
  extends the served `expiresAt` of GFS's latest build to its last map hour
  (capped inside the R2 lifecycle) until a newer build publishes; the client
  re-pins before the old expiry, leaves the held run within a minute of a newer
  one, and tones the run age as stale. Update [operations](operations.md).
  Regional and ICON models are not held.
- **Ridge soaring at ridge and coastal launches** (`apps/preview` sites,
  [#332](https://github.com/avlayers/av-layers/issues/332)): an on-sector laminar day at Torrey Pines or Karioitahi reads as no
  thermals. Launch fit gains a soarable tier for ridge and coastal launches. It
  ships only if a past-season check at Woodstock and the Crawford range /
  Randolph NH, scored against Mt Washington summit and other crest winds, says
  soarable on under 5% of blown-out days and catches at least 70% of in-range
  on-slope days. Lift strength, a ridge map and mountain faces are out of scope;
  lee rotor moved to Mountain wave.

## Next

- **Every launch fits its gust at once** (`apps/batch`, `apps/preview` sites,
  [#330](https://github.com/avlayers/av-layers/issues/330)): `launchFit` reads the gust only for launches
  [`SiteHazards`](../apps/preview/src/features/sites/site-hazards.ts) samples
  near the centre, so the rest show cross until it loads. Carry `wind-gust-10m`
  in a sixth map-data slot ([constraint 2](#constraints)).
- **Fine-column thermal velocity** (`@av/forecast`, `@av/client`,
  `@av/windgram`, [#333](https://github.com/avlayers/av-layers/issues/333)): the fine ceiling uses a `w*` over the fine cell's
  depth ([`clearance-cell.ts`](../packages/forecast/src/clearance-cell.ts)),
  while the map, Point Card climb and Windgram read the native
  `thermal-velocity`, so summits climb stronger than their ceiling implies.
  Publish a fine `w*` beside fine lift and read it on every surface.
- **GFS outlook follow-ups** (`apps/batch`, `@av/client`, [#334](https://github.com/avlayers/av-layers/issues/334)): mark each
  outlook day whose stars changed since the previous run (`4★ → 2★`); write a
  terrain reference at plan time so tail shards stop loading fine terrain; and
  dispatch GFS at its last map hour so maps publish about 25 min sooner.
- **Small fixes from the December push** (several areas, [#335](https://github.com/avlayers/av-layers/issues/335)): a checklist of
  low findings left by reviews, each a few lines. The legacy
  `EARLIER_COVERAGE_IDS` entry goes on 2026-12-20.

## Later

- **Surface physics research** (`@av/forecast`, `@av/soaring`, `@av/solar`,
  [#336](https://github.com/avlayers/av-layers/issues/336)): land/water donor partitioning from each model's static land fraction,
  fine-scale snow cover, and sub-grid slope solar incidence from the `90 m` DEM.
  Each needs a real-data study and a frozen replay case before it changes
  published lift.
- **Regional and convection-permitting models** (`models.json`,
  [`split-grib`](../apps/batch/src/split-grib/README.md),
  [#298](https://github.com/avlayers/av-layers/issues/298)): `icon-za` for
  Southern Africa (`0.125° → 1.3 km`), DWD ICON-D2 (`2.2 km`, `48 h`) and
  MeteoSwiss ICON-CH1/CH2 (`1 km`, `33 h`; `2.1 km`, `120 h`).
- **Mountain wave** (`av-wrf`, `apps/api`, `apps/preview`, [#337](https://github.com/avlayers/av-layers/issues/337)): twice-daily
  `av-wrf` wave domains with a `50 hPa` top and damping layer, then a bounded
  `/transect` reader and a Route Planner mode plotting isentropes and `w` across
  barriers. Lee rotor hazard follows the wave domains.
- **Flight-day observations** (`apps/telemetry`, `apps/preview`,
  [#299](https://github.com/avlayers/av-layers/issues/299)): live stations and
  radiosondes with observed-minus-model deltas on the Point Card and Sounding,
  OpenAIP airspace on the map and route profile, a `-3 h..0 h` radar and
  satellite scrub, and foehn `ΔP` monitors.
- **Archive, calibration and open API** (`apps/batch`, `apps/api`,
  [#300](https://github.com/avlayers/av-layers/issues/300)): a `90 d` compact
  archive for `.igc` replay, MOS bias tables fitted against it, and a documented
  public JSON API with an embeddable launch card and scheduled `av-clock` club
  digests.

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
