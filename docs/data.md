# Reading the forecast

Each build packages one model run's numeric map data, point samples, profiles,
and metadata. Maps and point queries evaluate the same grids and interpolation
rules.

## Layers and missing values

- `usable-lift-msl`: usable thermal top in metres MSL.
- `usable-lift-agl`: usable depth in metres AGL (`model-AGL` for native ground
  or `terrain-AGL` for prepared Copernicus GLO-90 surface elevation, which
  includes vegetation and buildings).
- `precip-rate`: liquid-water-equivalent interval mean in mm/h (`APCP` on
  GFS/RRFS/HRDPS, `TOT_PREC` on ICON-EU/ICON, `precip_mm_hr` on av-wrf). Drawn
  on maps from `field-precip-rate` map data (older builds retain `rain` raster
  tiles until expiry).
- `cloud-cover-total`, `cloud-cover-low`: percent in `[0, 100]` (with 0.0001
  boundary tolerance); values outside that range are `unavailable`.
- `cape-jkg`: CAPE in J/kg (`>= 0`; values in `[-1.5, 0)` clamp to `0` for
  HRDPS's `-1` no-buoyancy code; lower values are `unavailable`).

Source field details live in [models.json](../packages/contracts/config/models.json)
and [layers.ts](../packages/contracts/src/layers.ts):

- GFS, RRFS, HRDPS: surface CAPE and valid-time 10 m gusts (`GUST` /
  `GUST_AGL-10m`; HRDPS masks `-999` CAPE as `unavailable`).
- ICON-EU, ICON: mixed-layer `CAPE_ML` and interval-maximum `VMAX_10M`.
- GFS, RRFS star builds: most-unstable CAPE (`CAPE:255-0 mb above ground`); RRFS
  adds hourly max lightning threat (`LTNG`, UPP LTG3) for
  [storm bolts](science.md#storm-bolts) and uses Eta sea-level pressure (`MSLET`).

Every layer tracks its own input masks independently and stays available at
night (except thermal lift). Layer descriptors carry each model's `definition`.

### Sample statuses

- `valid`: finite numeric value.
- `no-usable-lift`: daytime column solved to zero usable lift, or dark across
  the frame's interval and valid time (`solarElevation <= -0.833°`, support `0`).
  Public MSL is `null`; AGL is `0`.
- `unavailable`: missing/invalid inputs or frame absent on that surface (`null`).
- `outside-domain`: outside the product's coverage mask (`null`).

Sample responses also return `interpolated` and bitmask `support` flags from
contributing cells.

## Coverage and resolution

[Configured models](reference.md#configured-models) define coverage, subdivision
factors, and tile zooms. Coverage intersects cell footprints with pinned Natural
Earth polygons plus a 1-cell interpolation halo
([build_masks.py](../scripts/masks/build_masks.py),
[build_fine_masks.py](../scripts/masks/build_fine_masks.py)).

Version-5 manifests assign lift to the fine terrain-column surface and weather
scalars to the native surface; each sample's `surfaceId` names its grid and
ground reference. ICON-EU and ICON map each output cell to one nearest
triangular-mesh column ([split-grib](../apps/batch/src/split-grib/README.md)).

## Time and retention

- `cycle`: upstream initialization time (UTC).
- `validTime`: forecast valid time (UTC).
- `intervalStart` / `intervalEnd`: trailing flux and precipitation window (UTC;
  for HRDPS, precipitation only because fluxes are valid-time snapshots).
- `createdAt` / `ageSeconds`: build creation time and elapsed age.

Forecast windows and intervals live in
[models.json](../packages/contracts/config/models.json). `mapFrameCount` selects
the map prefix; native samples and profiles cover the full frame axis including
night:

- **GFS**: hourly/3-hourly maps end at `mapEndHour = 72`; 3-hourly native
  samples and profiles continue to 168 h for the outlook. From 75 h, 3 h
  trailing means dilute short showers and read clear-day peak heat flux ~5–14%
  low and ~1.5 h late (~2–5% lower $w_*$).
- **`regional-daylight` models**: follow the
  [daylight selection rule](science.md#input-fields).
- **`/profile` vs `/sample`**: `/profile` snaps to the nearest covered native
  cell (`cell`) and returns its scalars, levels, and `derived` diagnostics;
  `/sample` and `/samples` interpolate at the requested coordinates
  ([point-products.ts](../packages/contracts/src/point-products.ts)).

API freshness uses the last rendered map frame's `validTime`. Historical frames
remain readable until `expiresAt` ([operations](operations.md)).

## On-disk format

Each published build writes immutable objects under `builds/{model}/{buildId}/`
and updates `catalog/{model}/latest.json`. Format cutovers follow the `N` /
`N - 1` retention policy in
[extensions](extensions.md#change-an-on-disk-format-or-descriptor).

| Object family | R2 key pattern | Version / format | Layout & schema owner |
| --- | --- | --- | --- |
| Model pointer | `catalog/{model}/latest.json` | `version: 1` | `latestBuildId` and `retained[]` (`RETENTION_DAYS = 2`); [publication.ts](../packages/contracts/src/publication.ts) |
| Build manifest | `builds/{model}/{buildId}/manifest.json` | `version: 5` | `frames`, `mapFrameCount`, `surfaces` (`fine`, `native`), `artifacts`, optional `mapData`, `descriptors`; [publication.ts](../packages/contracts/src/publication.ts) |
| Provenance index & frames | `builds/{model}/{buildId}/provenance.json`, `provenance/{frame}.json` | `version: 2`, frame `version: 1` | Frame index with per-frame `sha256` and `bytes` referencing upstream receipts; [publication.ts](../packages/contracts/src/publication.ts) |
| Sparse coverage | `coverage/{coverageHash}/{manifest.json,sparse.bin,tiles.bin}` | `version: 2`, `SCV1` (`0x31564353`) | `16 × 16` block index with 32-byte `output`/`halo` bitsets and zoom tile bitsets; [sparse-coverage.ts](../packages/contracts/src/sparse-coverage.ts) |
| Prepared sparse terrain | `terrain/prepared/{hash}/{manifest.json,elevation-{i}.f32,valid-{i}.u8}` | `version: 2`, `layoutVersion: 1` | Active-cell `Float32` EGM2008 elevations and `Uint8` validity masks in `SparseCoverage` order; [sparse.ts](../apps/batch/src/terrain/sparse.ts) |
| Scalar sample shards | `builds/{model}/{buildId}/surfaces/{surfaceId}/samples/g{group}-b{shard}.bin` | `frame-group-block-shards-v1` | `16 × 16` blocks with `+1` seam (`17 × 17` cells), 5-byte records (`f32 value`, `u8 flags`); [sample-pack.ts](../packages/forecast/src/sample-pack.ts) |
| Native profile shards | `builds/{model}/{buildId}/surfaces/{surfaceId}/profiles/g{group}-b{shard}.bin` | `native-column-profile-v1` | Same `16 × 16` seam geometry; `8 + 14 × levelCount` bytes per cell-frame; [profile-pack.ts](../packages/forecast/src/profile-pack.ts) |
| Retained raster archives | `builds/{model}/{buildId}/{layer}/{frame}.pmtiles` | PMTiles v3 (`256 × 256` lossless WebP) | [pmtiles.ts](../apps/api/src/pmtiles.ts) for builds preceding [numeric lift](operations.md#lift-map-delivery) |
| Numeric wind map data | `builds/{model}/{buildId}/map-data.json`, `map-data/{frame}.json`, `map-data/{frame}/{kind}-{page}.{bin,idx}` | Root `version: 1`, frame `version: 6` (`4`–`5` legacy) | Equal-sized `wind`, `fine`, `overview-{stride}`, `lift-{stride}`, and `field-{layer}` chunks with 32-byte SHA-256 index entries; [wind-data.ts](../packages/contracts/src/wind-data.ts) |

### Historical archive format (`windy-av-archive`)

[`apps/archive`](../apps/archive/README.md) writes append-only objects
(`If-None-Match: "*"`) into the archive bucket:

| Object family | R2 key pattern | Version / format | Layout & schema owner |
| --- | --- | --- | --- |
| Publication ledger & receipts | `ledger/v1/{env}/{model}/segments/{epoch}-{firstSeq}-{lastSeq}.json`, `confirmed/{epoch}-{seq}-{buildId}.json` | `version: 1` | Monotonic pointer activation segments and live API confirmation receipts; [publication.ts](../packages/contracts/src/publication.ts), [ledger.ts](../apps/archive/src/ledger.ts) |
| Ledger checkpoints | `ledger/v1/{env}/{model}/checkpoints/seq-{reverseRevision}.json.zst` | `version: 1` | [ledger-checkpoint.ts](../apps/archive/src/ledger-checkpoint.ts) |
| Self-describing rosters | `rosters/v1/{env}/coords/{rosterHash}.json.zst`, `attribution/{attributionHash}.json.zst`, optional `stations-active.json` | `version: 1`, Zstd JSON | Morton-sorted coordinates and content-addressed `probes`, `stations`, `pge`, `osm` attribution; [cycle.ts](../apps/archive/src/cycle.ts) |
| Generation point extracts | `runs/{env}/{model}/{buildId}/{generationHash}/{manifest.json,descriptors.json,points.json.zst}` | `version: 1`, Zstd JSON parts (`<= 48 MiB`) | Covered point samples and verified frame intervals; [extract.ts](../apps/archive/src/extract.ts) |
| Native donor profiles | `profiles/v1/{env}/{model}/{buildId}/gen-{generationHash}/{manifest.json,profiles.json.zst}` | `version: 1`, Zstd JSON parts (`<= 48 MiB`) | Deduplicated native columns and same-donor `DERIVED_LAYERS` scalars; [profiles.ts](../apps/archive/src/profiles.ts) |
| Regional WRF full grids | `grids/v1/{env}/{model}/{buildId}/{grid-archive.json,manifest.json,provenance.json,shards/...}`, `assets/{coverage,terrain}/{hash}/...` | `version: 1`, planar Zstd | 5-byte planar-transposed Zstd shards and content-addressed coverage/terrain; [grids.ts](../apps/archive/src/grids.ts) |
| Compacted partitions | `compacted/v1/{env}/{model}/{partitionKey}/gen-{compactionId}/{manifest.json,part-{i}.json.zst}`, `catalog/seq-{seq}.json` | `version: 1`, Zstd JSON (`<= 128 MiB`) | Morton-sorted parts and immutable catalog pointers; [compact.ts](../apps/archive/src/compact.ts) |

## Numeric wind map data

Hosted builds and local builds with `AV_NUMERIC_WIND=true` publish binary map
data (`mapData` on the manifest). Builds without `mapData` return `409
product-unavailable` on `/data/...`.
[wind-data.ts](../packages/contracts/src/wind-data.ts) owns the wire contract:

- **`GET .../data/{frame}`**: `WindFrameDescriptor` (`version: 6`, legacy `4`–`5`)
  with tile sizes (`16` wind, `64` fine), `levels`, `wind`, `fine`, `overview`,
  `lift` pyramid, `fields` scalar pyramids, and optional base64 sparse bitsets
  (`windMask`, `fineMask`) mapping compact slot `s` to the `s`-th set bit.
- **`GET .../data-layout`**: shared `FrameLayout` across all frames of a build
  (or `404` when frames differ); chunks still verify against per-frame digests.
- **`GET .../data/{frame}/{kind}/{tile}`**: gzip-compressed
  `application/octet-stream` for one slot or a single-page inclusive span
  (`start-end`, <= 1 MiB, <= 64 chunks). Each page holds <= 512 equal-sized
  chunks in `{kind}-{page}.bin` with 32-byte SHA-256 digests in `{kind}-{page}.idx`.

### Little-endian chunk layouts

Versions 5 and 6 store `fine` and `lift-{stride}` chunks in byte planes (byte 0
of every cell, then byte 1, etc.) for ~25% smaller gzip size; version 4 stores
cells interleaved.

- **`wind` (`WND2`)**: 12-byte header (`magic = 0x32444e57`, `u16 version = 1`,
  `u16 levels`, `u32 columns = tileSize²`), then per column a 9-byte 10 m
  surface vector (`f32 u`, `f32 v`, `u8 status`) and `levels` ascending 13-byte
  upper-air records (`f32 heightMsl`, `f32 u`, `f32 v`, `u8 status`).
- **`fine`**: `64 × 64` 10-byte cells (`i16 terrainM`, `u16 liftMsl`,
  `u16 liftAgl`, `u8 mslFlags`, `u8 aglFlags`, `u8 terrainStatus | (outputBit << 4)`,
  `u8 0`). Lift encodes `round(m) + 1000` (`LIFT_VALUE_OFFSET`), `0` when
  unavailable/outside; flags store status in bits 0–1 and support in bits 2–7.
- **`lift-{stride}`**: doubling strides from 2; `32 × 32` 6-byte cells
  (`u16 liftMsl`, `u16 liftAgl`, `u8 mslFlags`, `u8 aglFlags`). Each level
  aggregates 2 × 2 cells from the level below (recursive mean of means). Status
  precedence: outside if majority outside; else unavailable if majority
  unavailable; else valid if >= half valid; else no-lift. Support bits require
  >= half of valid inputs. Stride 2 shares `fineMask`; coarser levels carry
  their own `mask`. Preview picks the coarsest level at <= 2 px/cell (hysteresis
  to 2.5 px/cell) within 1 MiB fetch / 2 MiB mosaic caps.
- **`field-{layer}`** (v5–6): `64 × 64` planar 3-byte cells (`u16 stored`,
  `u8 flags`) per [`FIELD_ENCODINGS`](../packages/contracts/src/wind-data.ts)
  entry (`stored = round(value × scale) + offset`, `0` when unavailable/outside).
  Aggregates 2 × 2 cells by `mean` or `max`:
  - `precip-rate`: storm level in flag bits 2–3 (`PRECIP_STORM_MASK`: `0` none,
    `2` thunderstorm, `3` RRFS model lightning; `1` reserved). Coarser cells
    keep mean rate and max storm level; read storm level directly from flags.
  - `surface-lcl-msl`: cloud tier in bits 2–3 (`CLOUD_TIER_MASK`: `0` blue, `1`
    maybe, `2` cumulus, `3` spreads out), `CLOUD_HILLS` bit 4, `CLOUD_LAND`
    bit 5 ([cloud base](science.md#cloud-base)).
- **`overview-{stride}`**: `32 × 32` planar chunks (`i16 u`, `i16 v` at
  `0.01 m/s`, `u8 status`; 5,120 bytes; `±327.67 m/s` range). Chunk ID is
  `mode × tiles + tile`. v4–5 carry 12 modes (`0` surface, `1..10` AGL heights
  20–4,000 m, `11` top of lift); v6 appends 12 MSL heights (`12..23` =
  100–5,500 m MSL), marking below-terrain/below-lowest-level cells as status `1`
  (`no-usable-lift`) and aggregating pyramids from exact native-cell counts.

## Colour and interpolation

[layers.ts](../packages/contracts/src/layers.ts) defines palettes and legend
labels, snapshotted into each manifest. MSL maps colour known no-lift cells at
stored ground elevation; AGL maps leave no-lift and nonpositive values clear;
unavailable and outside-domain cells stay clear in both.

Bilinear interpolation runs when all four surrounding cells are valid (or
`no-usable-lift` on lift layers); any missing contributor falls back to nearest
cell. Above-ground wind interpolation renormalizes across valid above-ground
donors near steep terrain. Exact rules live in [science](science.md).
