# Reading the forecast

Each build packages one model run's numeric map data, point samples, profiles,
and metadata. Maps and point queries evaluate the same grids and interpolation
rules.

## Layers and missing values

Layer definitions, units, and normalization bounds live in
[layers.ts](../packages/contracts/src/layers.ts) and
[models.json](../packages/contracts/config/models.json):

- `usable-lift-msl`: usable thermal top in metres MSL.
- `usable-lift-agl`: usable depth in metres AGL (`model-AGL` for native ground
  or `terrain-AGL` for prepared Copernicus GLO-90 surface elevation, which
  includes vegetation and buildings).
- `precip-rate`: liquid-water-equivalent interval mean in mm/h (`APCP` on
  GFS/RRFS/HRDPS, `TOT_PREC` on ICON-EU/ICON, `precip_mm_hr` on av-wrf). Drawn
  on maps from `field-precip-rate` map data (older builds retain `rain` raster
  tiles until expiry).
- `cloud-cover-total`, `cloud-cover-low`: percent in `[0, 100]`
  ([inputs.ts](../packages/forecast/src/inputs.ts)).
- `cape-jkg`: CAPE in J/kg (`>= 0`; HRDPS `-1` clamps to `0` and `-999` masks as
  `unavailable`).

Per-model CAPE and gust source bindings:

- GFS, RRFS, HRDPS: surface CAPE and valid-time 10 m gusts (`GUST` /
  `GUST_AGL-10m`). GFS and RRFS star builds add most-unstable CAPE
  (`CAPE:255-0 mb above ground`); RRFS adds hourly max lightning threat (`LTNG`,
  UPP LTG3) for [storm bolts](science.md#storm-bolts) and uses Eta sea-level
  pressure (`MSLET`).
- ICON-EU, ICON: mixed-layer `CAPE_ML` and interval-maximum `VMAX_10M`.
- av-wrf: AFWA most-unstable CAPE (`max θ_e`, `p > 500 hPa`) and model gusts
  ([models.json](../packages/contracts/config/models.json)).

Each layer tracks its own input masks independently and stays available at night
(except thermal lift). Layer descriptors carry each model's `definition`.

### Sample statuses

- `valid`: finite numeric value.
- `no-usable-lift`: daytime column solved to zero usable lift, or dark per
  [daylight gating](science.md#input-fields). Public MSL is `null`; AGL is `0`.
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
  for HRDPS, see [statistical windows](science.md#statistical-windows)).
- `createdAt` / `ageSeconds`: build creation time and elapsed age.

Forecast windows live in [models.json](../packages/contracts/config/models.json).
`mapFrameCount` selects the map prefix; native samples and profiles cover the
full frame axis including night:

- **GFS**: maps end at `mapEndHour = 72`; 3-hourly native samples and profiles
  continue to 168 h for the outlook. From 75 h, 3 h trailing means dilute short
  showers and read clear-day peak heat flux ~5–14% low and ~1.5 h late (~2–5%
  lower $w_*$).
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
`N - 1` policy in [extensions](extensions.md#change-an-on-disk-format-or-descriptor).

| Object family | R2 key pattern | Version / format | Layout & schema owner |
| --- | --- | --- | --- |
| Model pointer | `catalog/{model}/latest.json` | `version: 1` | `latestBuildId` and `retained[]` (`RETENTION_DAYS = 2`); [publication.ts](../packages/contracts/src/publication.ts) |
| Build manifest | `builds/{model}/{buildId}/manifest.json` | `version: 5` | `frames`, `mapFrameCount`, `surfaces`, `artifacts`, `mapData`, `descriptors`; [publication.ts](../packages/contracts/src/publication.ts) |
| Provenance index & frames | `builds/{model}/{buildId}/provenance.json`, `provenance/{frame}.json` | `version: 2`, frame `version: 1` | Per-frame `sha256` and `bytes` for upstream receipts; [publication.ts](../packages/contracts/src/publication.ts) |
| Sparse coverage | `coverage/{coverageHash}/{manifest.json,sparse.bin,tiles.bin}` | `version: 2`, `SCV1` | `16 × 16` block index, `output`/`halo` bitsets, zoom tile bitsets; [sparse-coverage.ts](../packages/contracts/src/sparse-coverage.ts) |
| Prepared sparse terrain | `terrain/prepared/{hash}/{manifest.json,elevation-{i}.f32,valid-{i}.u8}` | `version: 2`, `layoutVersion: 1` | Active-cell `Float32` EGM2008 elevations and `Uint8` validity masks; [sparse.ts](../apps/batch/src/terrain/sparse.ts) |
| Scalar sample shards | `builds/{model}/{buildId}/surfaces/{surfaceId}/samples/g{group}-b{shard}.bin` | `frame-group-block-shards-v1` | `16 × 16` blocks (`+1` seam), 5-byte cell records; [sample-pack.ts](../packages/forecast/src/sample-pack.ts) |
| Native profile shards | `builds/{model}/{buildId}/surfaces/{surfaceId}/profiles/g{group}-b{shard}.bin` | `native-column-profile-v1` | `16 × 16` seam geometry, ascending native levels; [profile-pack.ts](../packages/forecast/src/profile-pack.ts) |
| Retained raster archives | `builds/{model}/{buildId}/{layer}/{frame}.pmtiles` | PMTiles v3 (`256 × 256` lossless WebP) | [pmtiles.ts](../apps/api/src/pmtiles.ts) for builds preceding [numeric lift](operations.md#lift-map-delivery) |
| Numeric wind map data | `builds/{model}/{buildId}/map-data.json`, `map-data/{frame}.json`, `map-data/{frame}/{kind}-{page}.{bin,idx}` | Root `version: 1`, frame `version: 6` (`4`–`5` legacy) | Equal-sized chunks with 32-byte SHA-256 index entries; [wind-data.ts](../packages/contracts/src/wind-data.ts) |

### Historical archive format (`windy-av-archive`)

[`apps/archive`](../apps/archive/README.md) writes append-only objects
(`If-None-Match: "*"`) into the archive bucket:

| Object family | R2 key pattern | Format | Schema owner |
| --- | --- | --- | --- |
| Publication ledger & receipts | `ledger/v1/{env}/{model}/segments/{epoch}-{firstSeq}-{lastSeq}.json`, `confirmed/{epoch}-{seq}-{buildId}.json` | `version: 1` JSON | [publication.ts](../packages/contracts/src/publication.ts), [ledger.ts](../apps/archive/src/ledger.ts) |
| Ledger checkpoints | `ledger/v1/{env}/{model}/checkpoints/seq-{reverseRevision}.json.zst` | `version: 1` Zstd JSON | [ledger-checkpoint.ts](../apps/archive/src/ledger-checkpoint.ts) |
| Self-describing rosters | `rosters/v1/{env}/coords/{rosterHash}.json.zst`, `attribution/{attributionHash}.json.zst`, `stations-active.json` | `version: 1` Zstd JSON | [cycle.ts](../apps/archive/src/cycle.ts) |
| Generation point extracts | `runs/{env}/{model}/{buildId}/{generationHash}/{manifest.json,descriptors.json,points.json.zst}` | `version: 1` Zstd JSON (`<= 48 MiB`/part) | [extract.ts](../apps/archive/src/extract.ts) |
| Native donor profiles | `profiles/v1/{env}/{model}/{buildId}/gen-{generationHash}/{manifest.json,profiles.json.zst}` | `version: 1` Zstd JSON (`<= 48 MiB`/part) | [profiles.ts](../apps/archive/src/profiles.ts) |
| Regional WRF full grids | `grids/v1/{env}/{model}/{buildId}/{grid-archive.json,manifest.json,provenance.json,shards/...}`, `assets/{coverage,terrain}/{hash}/...` | `version: 1` planar Zstd | [grids.ts](../apps/archive/src/grids.ts) |
| Compacted partitions | `compacted/v1/{env}/{model}/{partitionKey}/gen-{compactionId}/{manifest.json,part-{i}.json.zst}`, `catalog/seq-{seq}.json` | `version: 1` Zstd JSON (`<= 128 MiB`) | [compact.ts](../apps/archive/src/compact.ts) |

## Numeric wind map data

Hosted builds and local builds with `AV_NUMERIC_WIND=true` publish binary map
data (`mapData` on the manifest; builds without it return `409
product-unavailable` on `/data/...`).
[wind-data.ts](../packages/contracts/src/wind-data.ts) owns all schemas, binary
field layouts, flag bitmasks, and encoding constants:

- **`GET .../data/{frame}`**: `WindFrameDescriptor` (`version: 6`, legacy `4`–`5`)
  with pyramid descriptors and optional sparse bitsets (`windMask`, `fineMask`).
- **`GET .../data-layout`**: shared `FrameLayout` across frames (or `404` when
  frames differ); chunks verify against per-frame digests.
- **`GET .../data/{frame}/{kind}/{tile}`**: gzip-compressed
  `application/octet-stream` for one slot or a single-page span (`<= 1 MiB`,
  `<= 64` chunks; `<= 512` chunks/page in `{kind}-{page}.bin` + `.idx`).

Versions 5–6 store `fine`, `lift-{stride}`, and `field-{layer}` chunks in byte
planes (~25% smaller gzip); version 4 stores cells interleaved.

| Kind | Tile size | Purpose & aggregation |
| --- | --- | --- |
| `wind` (`WND2`) | `16 × 16` | 10 m surface vector + ascending upper-air `(heightMsl, u, v, status)` columns |
| `fine` | `64 × 64` | Fine-grid DEM elevation, MSL/AGL lift, and status/support flags |
| `lift-{stride}` | `32 × 32` | Recursive 2 × 2 lift pyramid (doubling strides from 2; stride 2 shares `fineMask`). Status precedence: `outside` if `outside > covered`; else `unavailable` if `unavailable > valid + noLift`; else `valid` if `valid > 0 && valid >= noLift`; else `no-lift` |
| `field-{layer}` | `64 × 64` | Native scalar pyramids per `FIELD_ENCODINGS`. Continuous fields aggregate 2 × 2 by `mean` or `max` (`precip-rate` carries [storm levels](science.md#storm-bolts) in flags); `star-rating` and `surface-lcl-msl` aggregate directly from native cells ([cloud base](science.md#cloud-base)) |
| `overview-{stride}` | `32 × 32` | Per-height planar `i16` wind chunks (`mode × tiles + tile`). v4–5 carry 12 modes (surface, 10 AGL, top of lift); v6 appends 12 MSL heights (24 total) aggregated from exact native counts |

## Colour and interpolation

[layers.ts](../packages/contracts/src/layers.ts) defines palettes and legend
labels, snapshotted into each manifest. MSL maps colour known no-lift cells at
stored ground elevation; AGL maps leave no-lift and nonpositive values clear;
unavailable and outside-domain cells stay clear in both. Exact bilinear and
above-ground wind interpolation rules live in
[science](science.md#reconstruction-and-storage).
