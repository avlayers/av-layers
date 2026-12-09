# Roadmap

See [deployments](status.md) for live applications, [science](science.md) for
current calculations, [data](data.md) for published formats, and
[extensions](extensions.md) for adding models and layers. This page lists
proposed work only; shipped behaviour is described by those guides and the code
they link, not here.

## Architectural & budget invariants

Every proposed addition below must hold five production invariants enforced by
[`format.ts`](../packages/contracts/src/format.ts),
[`capacity.ts`](../apps/batch/src/capacity.ts),
[`whole-domain/capacity.ts`](../apps/batch/src/whole-domain/capacity.ts), and
[serving budgets](serving-budgets.md):

1. **Packed sample & profile formats:** every bit of the 1-byte `flags` field in
   the 5-byte scalar sample record (`CELL_BYTES = 5`) is assigned in
   [`layers.ts`](../packages/contracts/src/layers.ts) (`STATUS_MASK` bits `0–1`,
   `SUPPORT_MASK` bits `2–7`). Scalar sample shards pack up to
   `SERVING_GROUP_FRAMES = 24` hours per group in
   [`serving-groups.ts`](../apps/batch/src/serving-groups.ts) (`MAX_V5_SHARD_BYTES = 64 MiB`),
   while `MAX_SAMPLE_VALUES = 256` bounds per-request `/sample` and `/samples`
   selections (`MAX_SAMPLE_RANGE_BYTES = 256 KiB`). Upper-air columns already
   publish in `native-column-profile-v1`
   ([`profile-pack.ts`](../packages/forecast/src/profile-pack.ts)) at
   `8 + 14 × levelCount` bytes (`pressureHpa`, `heightM`, `temperatureC`,
   `dewPointC`, `uWindMps`, `vWindMps`, `omegaPaS`). New diagnostic or
   provenance flags must therefore ride on `/profile` metadata or dedicated
   channels rather than redefining `u8` sample support bits.
2. **Numeric map-data descriptors & field slots:** version-5 numeric map frames
   ([`wind-data.ts`](../packages/contracts/src/wind-data.ts)) occupy 5 of
   `MAX_FRAME_FIELDS = 8` byte-plane scalar pyramids (`precip-rate`,
   `thermal-velocity`, `bl-convergence`, `bl-w`, `star-rating`) within
   `WIND_FRAME_LIMIT = 32 KiB` per `map-data/{frame}.json` descriptor. Expanding
   global land masks or adding scalar map fields requires omitting
   frame-invariant tile bitsets from per-frame `map-data/{frame}.json` when
   `data-layout` publishes them so dense GFS frames cannot exceed `32 KiB`.
3. **Immutable NWP Worker budget (`apps/api`):** `apps/api` enforces an
   `850,000 B` unminified bundle gate (~`811 KB` measured) and a `115 MiB`
   20-request memory envelope. Ephemeral live observations, radar/satellite
   nowcasts, and airspace vector feeds belong in an isolated telemetry Worker
   and static R2 CDN assets rather than inside `apps/api`, and must never mutate
   immutable SHA-256 build artifacts, `?run=` briefing URLs, or
   [offline packs](decisions/0006-service-worker.md).
4. **Static terrain kinematics over per-run rasters:** time-invariant `90 m` DEM
   properties (slope, aspect, upwind horizon blocking, land/water/glacier cover)
   belong in reusable immutable `terrain/` assets combined at batch time or in
   client WebGL2 shaders (`LiftMapOverlay`), avoiding per-cycle R2 storage
   growth.
5. **Single-row HUD & lazy chunk discipline:** new visual diagnostics mount
   inside existing progressive surfaces (Windgram tabs,
   [Route Planner](decisions/0005-route-editor-is-custom.md) modes, file-drop
   handlers, or `⋯` presets) and lazy-loaded chunks (`0 B` added to startup JS),
   following [ADR 0002](decisions/0002-libraries-and-kept-infrastructure.md).

## Phase 1: Column coherence, surface physics & format headroom

- **Coherent fine-column Windgram dome & point terrain (`@av/forecast`, `@av/api`, `@av/windgram`):**
  expose `terrainM` on every `/sample` frame in
  [`sample.ts`](../apps/api/src/sample.ts) (preserving the ground elevation
  already written into `usable-lift-msl` on `STATUS_NO_LIFT` cells and
  `msl - agl` on valid cells) and evaluate or publish fine-column
  `thermal-velocity` alongside fine lift so the Windgram climb dome, Point Card
  ceiling, and map mosaic share one terrain column instead of pulling dome
  heights from the nearest native donor.
- **Profile derivation diagnostics & exercised `N` / `N-1` migration:** surface
  the reconstructed-column, below-ground-bridge, and
  [`clearanceCell`](../packages/forecast/src/clearance-cell.ts) fallback
  branches (plus active snow or slope modifiers) in `/profile` diagnostics
  without altering `CELL_BYTES = 5`, and keep representative prior-release
  fixture artifacts in CI to exercise dual-read / new-write before bumping any
  on-disk schema.
- **Explicit snow-cover (`SNOD`) & land/water Bowen partitioning (`@av/forecast`, `@av/soaring`, `models.json`):**
  ingest upstream snow depth/water-equivalent (`SNOD` / `WEASD` on GFS, RRFS,
  HRDPS; `W_SNOW` / `H_SNOW` on ICON; `SNOWH` on av-wrf) alongside a static
  `1 km` land/water/glacier fraction table prepared with
  [`terrain/sparse.ts`](../apps/batch/src/terrain/sparse.ts). Partition water
  and land donor weights separately across coastlines and alpine lakes (such as
  Lake Sevan), and damp positive transferred surface excess $\delta_0$ and
  sensible heat flux where fine cells sit on snow or permanent ice above bare
  donors — never inferring snow from $E(h_f) \le 0^\circ\text{C}$ alone, which
  falsely suppresses dry high-altitude summer rock peaks.
- **Anomaly-only sub-grid solar incidence (`@av/solar`, `@av/forecast`):**
  precompute per-cell $(\sin\phi, \cos\phi, \sin\lambda, \cos\lambda)$ and a
  `90 m → 1 km` 75th-percentile sunlit-facet normal $(n_E, n_N, n_U)$ in
  [`terrain/sparse.ts`](../apps/batch/src/terrain/sparse.ts) so per-frame
  East-North-Up solar incidence reduces to 6 multiplies and 3 adds. Scale
  sensible heating strictly by the unresolved fine-to-donor irradiance ratio
  $\mathrm{clamp}(\mathcal{I}_{\text{fine},p75} / \mathcal{I}_{\text{donor}}, 0.65, 1.25)$
  with a `0.25` diffuse sky-view floor (automatically `1.0` when
  `terrainSubdivisionFactor = 1`, preventing double-penalization of slopes
  already resolved by `1–3 km` NWP land-surface schemes).
- **Inertia-filtered trailing-window solar flux alignment (`@av/solar`, `@av/forecast`):**
  align multi-hour trailing mean fluxes (`3 h` GFS tail vs. `1 h` ICON/RRFS) to
  `validTime` using regularized [`solarFluxFactor`](../packages/solar/src/position.ts)
  ratios convolved with a `35 min` convective mixed-layer decay kernel so
  morning onset is unlagged without collapsing late-afternoon restitution lift
  to zero as $\cos\theta_z \to 0$.
- **Frame-descriptor mask deduplication & solver hot-loop speedups:** omit
  repeated `windMask`, `fineMask`, and pyramid tile bitsets from per-frame
  `map-data/{frame}.json` when `data-layout` publishes them (cutting GFS frame
  descriptors from ~`14 KB` to `< 3 KB` and unlocking `MAX_FRAME_FIELDS`
  headroom); replace up to 60 `Math.cbrt` bisection steps in
  [`usableLiftDepthM`](../packages/soaring/src/velocity.ts) with polynomial
  Newton-Raphson ($u = \zeta^{1/3}$); and advance a monotonic 4-donor level
  cursor across ascending heights when filling quad knots in
  [`column.ts`](../packages/soaring/src/column.ts).
- **Independent golden science case suite:** commit frozen replay benchmarks
  covering dry high-desert convection, spring snowpack, low stratus / capping
  inversion, overdeveloping cumulus, sea-breeze convergence, mountain lee wave,
  lake shoreline, and deep-valley clearance fallback with automated before/after
  diff reports.

## Phase 2: Soundings, 90 m shader ridge lift, wave transects & aircraft polars

- **Zero-fetch interactive Skew-T Log-P / Emagram + shear hodograph (`@av/windgram`):**
  add a lazy `Sounding` tab beside [`@av/windgram`](../packages/windgram/README.md)
  that renders directly from already-fetched `NativeProfile` rows anchored to
  fine `siteTerrain`: dry/moist adiabats, mixing-ratio lines, parcel trace,
  CAPE/CIN shading, LCL and usable-top markers, daytime surface trigger
  temperature, and an inset `0–6 km` wind hodograph (`0 B` in startup JS and
  `0 B` in `apps/api`).
- **Client-shader `90 m` orographic ridge lift & lee-rotor hazard (`apps/batch/src/terrain`, `apps/preview`):**
  publish a one-time static global `90 m` DEM slope-gradient and 8-azimuth
  upwind-horizon blocking pack in R2, and evaluate instantaneous `90 m`
  orographic lift and lee-rotor hazard directly in
  [`lift-map-overlay.ts`](../apps/preview/src/features/lift-map/lift-map-overlay.ts)
  from the active hour's `100 m / 250 m` numeric wind texture and low-level
  Froude/stability gating (`0 B` per-cycle batch storage across every model and
  hour).
- **Single-frame 2D spatial vertical cross-sections (`apps/api`, `apps/preview`):**
  trim shared schema footprint in [`routes.ts`](../apps/api/src/routes.ts) and
  add a bounded `/v1/models/:model/runs/:buildId/transect` reader sampling at
  most `48` native profile columns for a single frame (`< 192 KiB` coalesced
  `16 × 16` block reads). Expose a `Wave Transect` mode inside
  [`route-planner.tsx`](../apps/preview/src/features/route/route-planner.tsx)
  plotting potential temperature $\theta$ isentropes, signed vertical velocity
  $w$, cloud liquid/ice decks, and trapped lee-wave / rotor zones across
  mountain barriers.
- **Parameterized aircraft presets & hazard-gated XC potential distance (`@av/soaring`, `apps/preview`):**
  add an `Aircraft` preset in `⋯` (`Paraglider 1.2 m/s`, `Hang Glider 1.0 m/s`,
  `Sailplane MacCready polar`), widening route airspeed bounds beyond `80 km/h`
  and computing an XC Potential Flight Distance metric that explicitly zeroes or
  caps hours flagged for rain, storm hazards, or gale/foehn winds.

## Phase 3: High-resolution regional models, soaring Africa & `av-wrf` scaling

- **Selective soaring-Africa coverage & regional `icon-za` (`models.json`):**
  replace the blanket continent exclusion in
  [`models.json`](../packages/contracts/config/models.json) with a selective
  `soaring-land-v2` mask enabling Southern Africa (`ZAF`, `NAM`, `BWA`, `LSO`,
  `SWZ`, `ZWE`), the East African Rift (`KEN`, `TZA`), and the Atlas (`MAR`) at
  `< 12%` additional active GFS cells, paired with a `0.125° → 1.3 km` DWD ICON
  regional domain for Southern Africa matching `icon` (New Zealand).
- **European `1–2.2 km` convection-permitting open feeds (`apps/batch/src/split-grib`):**
  extend the [`split-grib`](../apps/batch/src/split-grib/README.md) adapter for
  **DWD ICON-D2** (`2.2 km → 1.1 km`, 45 model levels, `00/06/12/18Z` out `48 h`)
  and **MeteoSwiss ICON-CH1 / ICON-CH2** (`1.0 km` with
  `terrainSubdivisionFactor = 1` native Alpine valley winds out `33 h`, and
  `2.1 km` out `120 h`).
- **GFS 7-day point & star horizon (`72–168 h`):** extend GFS native scalar and
  profile frames in [`models.json`](../packages/contracts/config/models.json)
  with 3-hourly steps through `168 h` while keeping `mapEndHour` at `72 h` so
  7-day weekend Windgrams and Star strips ship without doubling fine DEM map
  storage.
- **Twice-daily 50-level `av-wrf` wave & XC domains (`av-wrf`, `av-clock`, [`wrf-zarr`](../apps/batch/src/wrf-zarr/README.md)):**
  expand custom WRF runs to `00Z` + `12Z` cycles with a raised `50 hPa` model
  top and upper Rayleigh damping layer so high-altitude mountain-wave transects
  resolve cleanly above `400 hPa`.

## Phase 4: Flight-day telemetry, airspace & nowcast overlays

- **Isolated `apps/telemetry` Worker & Forecast-vs-Observed deltas:** ingest
  open surface station feeds (MADIS/CWOP, AviationWeather METAR, European
  national open stations, FFVL, public Holfuy/OpenWindMap) and IGRA v2 live
  radiosondes into 5-minute geohash-sharded binary R2 tiles. Render live station
  wind-fit barbs on a dedicated `MapChannel`, overlay morning radiosonde traces
  on the `Sounding` tab, and surface explicit **Observed vs. Model `Δ`** badges
  (`ΔT`, `ΔTd`, `ΔWind`, trigger-time shift) on the Point Card without mutating
  published forecast builds.
- **Static OpenAIP airspace on map & route profile:** build daily OpenAIP vector
  `.pmtiles` archives into R2, drawn as an optional map channel and projected
  onto the Route Planner's vertical elevation profile as floor/ceiling airspace
  boxes.
- **Timeline `-3 h..0 h` radar/visible-satellite nowcast & regional Foehn `ΔP`:**
  prepend a lightweight `-3 h..0 h` observation scrub window (precipitation
  radar + geostationary visible cumulus onset) ahead of forecast hour `+1 h`,
  and compute cross-barrier MSLP pressure-difference (`ΔP`) foehn monitors from
  existing `mslp-hpa` series across key Alpine and mountain-wave corridors.

## Phase 5: 90-day `.igc` replay archive, MOS calibration & open API

- **Two-tier R2 retention (`2 d` hot / `90 d` compact cold) & `.igc` track replay:**
  keep `RETENTION_DAYS = 2` for full `map-data` and `.pmtiles` artifacts while
  archiving compact daily `route-pack` and `profile-pack` summaries in a 90-day
  cold prefix (`~3–5%` byte volume). Dropping an `.igc` tracklog onto the map
  lazily loads `@av/preview` replay tooling to compare achieved climbs and
  cloudbase against archived $w_*$, LCL, and convergence lines along the flown
  path.
- **Auditable station, radiosonde & flight-log MOS calibration:** fit seasonal
  and terrain-regime diurnal bias tables (`T2m`, `Td2m`, valley-wind timing, LCL
  offset) against the 90-day archive, live station history, and public XC ceiling
  envelopes, surfaced as an inspectable calibration band rather than an opaque
  black-box score.
- **Public developer JSON API, `<av-launch-card>` widget & club digests:**
  document and rate-limit public JSON endpoints for point series, arrival-time
  route corridors, and launch-sector suitability, paired with an embeddable
  `<av-launch-card>` web component and scheduled `av-clock` morning club
  briefing digests.
