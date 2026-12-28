# Reading the forecast

A published build packages one model run's map data, point samples, profiles
and metadata. Point queries sample the published grids. Zoomed-out maps use
[coarser aggregates](#numeric-wind-map-data).

## Layers and missing values

The [scalar reference](reference.md#scalar-quantities-and-units) lists units
and methods. See [configured models](reference.md#configured-models) for
each model's layers and weather field definitions.

- `usable-lift-msl`: usable thermal top in metres MSL.
- `usable-lift-agl`: usable depth in metres above the prepared Copernicus
  GLO-90 surface, including vegetation and buildings.
- `precip-rate`: liquid-water-equivalent interval mean in mm/h (`APCP` on
  GFS/RRFS/HRDPS, `TOT_PREC` on ICON-EU/ICON/ICON-CH, `precip_mm_hr` on WRF).
- `cloud-cover-total`: percent. HRDPS supplies total cover alone. GFS and the
  ICON grids also supply low, middle and high cover. RRFS and WRF add low
  cover ([cloud bands](science.md#meteogram-cloud)).
- `cape-jkg`: CAPE in J/kg (`>= 0`; HRDPS `-1` clamps to `0` and `-999` masks as
  `unavailable`).
- `visibility`: surface visibility in metres, clamped to 0–60,000, on GFS and
  RRFS (`VIS`).

Per-model CAPE and gust source bindings:

- GFS, RRFS, HRDPS: surface CAPE and valid-time 10 m gusts (`GUST` /
  `GUST_AGL-10m`). GFS and RRFS star builds add most-unstable CAPE
  (`CAPE:255-0 mb above ground`); RRFS adds hourly max lightning threat (`LTNG`,
  UPP LTG3) for [storm bolts](science.md#storm-bolts) and uses Eta sea-level
  pressure (`MSLET`).
- ICON-EU, ICON, ICON-CH1/CH2: mixed-layer `CAPE_ML` and interval-maximum `VMAX_10M`.
- WRF: AFWA most-unstable CAPE (`max θ_e`, `p > 500 hPa`) and model gusts
  ([models.json](../packages/contracts/config/models.json)).

Weather fields retain their own missingness masks at night. See
[daylight gating](science.md#input-fields) for lift and
[star ratings](science.md#hazards-cautions-night-and-bit-encoding) for night hazards.

### Sample statuses

- `valid`: finite numeric value.
- `no-usable-lift`: daytime column solved to zero usable lift, or dark per
  [daylight gating](science.md#input-fields). Public MSL is `null`; AGL is `0`.
- `not-evaluated`: convergence excluded by
  [filtering](science.md#filtering-and-terrainwave-removal) (`null`).
- `hazard`: star rating withheld (`null`). Read `star-rating-reason` for the
  hazard. A valid zero can mean night or no thermals.
- `unavailable`: missing/invalid inputs or frame absent on that surface (`null`).
- `outside-domain`: outside the product's coverage mask (`null`).

Samples also report `interpolated` and [support bits](reference.md#status-and-support-encodings).
Cloud flags come from the nearest contributor. Other support bits combine
across interpolated cells.

## Coverage and resolution

[Configured models](reference.md#configured-models) define coverage, subdivision
factors, and tile zooms. Coverage intersects cell footprints with pinned Natural
Earth polygons plus a 1-cell interpolation halo
([build_masks.py](../scripts/masks/build_masks.py),
[build_fine_masks.py](../scripts/masks/build_fine_masks.py)).

Version-5 manifests assign lift to the fine terrain-column surface and weather
scalars to the native surface; each sample's `surfaceId` names its grid and
ground reference. ICON-EU, ICON and ICON-CH map each output cell to one nearest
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
- **ICON-CH2**: maps end at 72 h; 3-hourly samples continue to 120 h. Its
  source stays hourly, so tail precipitation, fluxes and gusts cover only the
  hour before each frame, not the 3 h step.
- **`/profile` vs `/sample`**: `/profile` snaps to the nearest covered native
  cell (`cell`) and returns its scalars, levels, and `derived` diagnostics;
  `/sample` and `/samples` use [layer-specific sampling](science.md#reconstruction-and-storage)
  at the requested coordinates.

API freshness uses the last rendered map frame's `validTime`. Historical frames
remain readable until `expiresAt` ([operations](operations.md)).

## On-disk format

Each published build writes immutable objects under `builds/{model}/{buildId}/`
and updates `catalog/{model}/latest.json`. See
[extensions](extensions.md#change-an-on-disk-format-or-descriptor) for format cutovers.

| Object family | R2 key pattern | Version / format | Layout & schema owner |
| --- | --- | --- | --- |
| Model pointer | `catalog/{model}/latest.json` | `version: 1` | `latestBuildId`, `retained[]` and activation history in [publication-storage.ts](../packages/contracts/src/publication-storage.ts) |
| Build manifest | `builds/{model}/{buildId}/manifest.json` | `version: 5` | `frames`, `mapFrameCount`, `surfaces`, `artifacts`, `mapData`, `descriptors`; [publication.ts](../packages/contracts/src/publication.ts) |
| Provenance index & frames | `builds/{model}/{buildId}/provenance.json`, `provenance/{frame}.json` | `version: 2`, frame `version: 1` | Per-frame `sha256` and `bytes` for upstream receipts in [publication-storage.ts](../packages/contracts/src/publication-storage.ts) |
| Sparse coverage | `coverage/{coverageHash}/{manifest.json,sparse.bin,tiles.bin}` | `version: 2`, `SCV1` | `16 × 16` block index, `output`/`halo` bitsets, zoom tile bitsets; [sparse-coverage.ts](../packages/contracts/src/sparse-coverage.ts) |
| Paged coverage | `coverage/{coverageHash}/paged-v1/{root.json,p{i}.bin}` | `version: 1` | Block ranges for point reads in [sparse-coverage-paged.ts](../packages/contracts/src/sparse-coverage-paged.ts) |
| Prepared sparse terrain | `terrain/prepared/{hash}/{manifest.json,elevation-{i}.f32,valid-{i}.u8}` | `version: 2`, `layoutVersion: 1` | Active-cell `Float32` EGM2008 elevations and `Uint8` validity masks; [sparse.ts](../apps/batch/src/terrain/sparse.ts) |
| Star terrain reference | `terrain/prepared/reference/{hash}/{manifest.json,ridge-{i}.f32,floor-{i}.f32}` | `version: 1` | Native-grid elevation percentiles in [reference.ts](../apps/batch/src/terrain/reference.ts) |
| Ridge responses | `terrain/ridge/{build}/` | AVRM 1, AVRG 2 or 3 | [Ridge tiles](../apps/batch/src/ridge/README.md) |
| Scalar sample shards | `builds/{model}/{buildId}/surfaces/{surfaceId}/samples/g{group}-b{shard}.bin` | `frame-group-block-shards-v1` | `16 × 16` blocks (`+1` seam), 5-byte cell records; [sample-pack.ts](../packages/forecast/src/sample-pack.ts) |
| Native profile shards | `builds/{model}/{buildId}/surfaces/{surfaceId}/profiles/g{group}-b{shard}.bin` | `native-column-profile-v1` | `16 × 16` seam geometry, ascending native levels; [profile-pack.ts](../packages/forecast/src/profile-pack.ts) |
| Numeric wind map data | `builds/{model}/{buildId}/map-data.json`, `map-data/{frame}.json`, `map-data/{frame}/{kind}-{page}.{bin,idx}` | Root `version: 1`, frame `version: 6` (`4`–`5` legacy) | Equal-sized chunks with 32-byte SHA-256 index entries; [wind-data.ts](../packages/contracts/src/wind-data.ts) |
| [Series copy](operations.md#series-copy) | `series/v1/{model}/{buildId}/` | `version: 1` | Multi-hour chunks and final `index.json` in [wind-series.ts](../packages/contracts/src/wind-series.ts) |
| [Compact XC inputs](operations.md#xc-file) | `route-weather/v1/{model}/{buildId}/` | `route-weather/v1` | Private map-derived inputs for [route suggestions](architecture.md#choosing-weather-inputs). [Layout and index](../packages/contracts/src/route-weather.ts) and [cell codec](../packages/xc/src/route-inputs.ts) |
| [Launch file](operations.md#launch-file) | `launches/v1/{model}/{buildId}.bin` | `ALW1` | What a launch list reads of the point forecast, for every named launch, deflated by zoom 8 tile; [launch-file.ts](../packages/contracts/src/launch-file.ts) |
| [Launch history](operations.md#launch-file) | `history/v1/{model}/{buildId}.{bin,json.gz}` | `ALW1`, manifest `version: 5` | Production launch files kept past their build, each with its manifest, written last; [history.ts](../packages/contracts/src/history.ts) |
| [XC file](operations.md#xc-file) | `xc/v1/{model}/{buildId}.bin` | `AXC1` | Precomputed 4-polar Open and Closed-circuit XC reach across daylight map frames, deflated by `0/0/0` overview and `z5` detail tiles; [xc-file.ts](../packages/contracts/src/xc-file.ts) |

### Historical archive format (`windy-av-archive`)

[`apps/archive`](../apps/archive/README.md) writes append-only objects
(`If-None-Match: "*"`) into the archive bucket:

| Object family | R2 key pattern | Format | Schema owner |
| --- | --- | --- | --- |
| Publication ledger & receipts | `ledger/v1/{env}/{model}/segments/{epoch}-{firstSeq}-{lastSeq}.json`, `confirmed/{epoch}-{seq}-{buildId}.json`, `lost/{buildId}.json` | `version: 1` JSON | [publication-storage.ts](../packages/contracts/src/publication-storage.ts), [ledger.ts](../apps/archive/src/ledger.ts) |
| Ledger checkpoints | `ledger/v1/{env}/{model}/checkpoints/seq-{reverseRevision}.json.zst` | `version: 1` Zstd JSON | [ledger-checkpoint.ts](../apps/archive/src/ledger-checkpoint.ts) |
| Self-describing rosters | `rosters/v1/{env}/coords/{rosterHash}.json.zst`, `attribution/{attributionHash}.json.zst` | `version: 1` Zstd JSON | [cycle.ts](../apps/archive/src/cycle.ts) |
| Station rosters | `rosters/v1/{env}/stations/{payloadSha256}.json`, `stations-revisions/seq-{reverseRevision}.json` | JSON | [roster.ts](../apps/archive/src/roster.ts) |
| Station observations | `observations/v1/{env}/{YYYY-MM-DD}/{sha256}.json.zst` | Zstd JSON | [station-obs.ts](../apps/archive/src/station-obs.ts) |
| Generation point extracts | `runs/{env}/{model}/{buildId}/{generationHash}/{manifest.json,descriptors.json,points.json.zst,points-part-{i}.json.zst}` | `version: 1` JSON, Zstd point parts | [extract.ts](../apps/archive/src/extract.ts) |
| Native donor profiles | `profiles/v1/{env}/{model}/{buildId}/gen-{generationHash}/{manifest.json,profiles.json.zst,profiles-part-{i}.json.zst}` | `version: 1` JSON, Zstd profile parts | [profiles.ts](../apps/archive/src/profiles.ts) |
| Regional WRF full grids | `grids/v1/{env}/{model}/{buildId}/{grid-archive.json,manifest.json,provenance.json,shards/...}`, `assets/{coverage,terrain}/{hash}/...` | `version: 1` planar Zstd | [grids.ts](../apps/archive/src/grids.ts) |
| Compacted partitions | `compacted/v1/{env}/{model}/{partitionKey}/gen-{compactionId}/{manifest.json,part-{i}.json.zst}`, `catalog/seq-{seq}.json` | `version: 1` Zstd JSON (`<= 128 MiB`) | [compact.ts](../apps/archive/src/compact.ts) |
| Compaction checkpoints | `compacted/v1/{env}/{model}/checkpoints/seq-{reverseRevision}.json` | JSON | [compact-checkpoint.ts](../apps/archive/src/compact-checkpoint.ts) |

## Numeric wind map data

Hosted builds and local builds with `AV_NUMERIC_WIND=true` publish binary map
data (`mapData` on the manifest; builds without it return `409
product-unavailable` on `/data/...`).
[wind-data.ts](../packages/contracts/src/wind-data.ts) owns the schemas, binary
field layouts, flag bitmasks, and encoding constants;
[wind.ts](../packages/forecast/src/wind.ts) owns the `WND2` column layout:

- **`GET .../data/{frame}`**: `WindFrameDescriptor` (`version: 6`, legacy `4`–`5`)
  with pyramid descriptors and optional sparse bitsets (`windMask`, `fineMask`).
- **`GET .../data-layout`**: shared `FrameLayout` across frames (or `404` when
  frames differ); chunks verify against per-frame digests.
- **`GET .../data/{frame}/{kind}/{tile}`**: gzip-compressed
  `application/octet-stream` for one slot or a single-page span.
- **`GET .../data/{frame}/pack`** joins spans from one frame.
- **`GET .../series`** and **`GET .../series/pack`** expose the optional
  [series copy](operations.md#series-copy) for multi-hour downloads.

Versions 5–6 store `fine`, `lift-{stride}`, and `field-{layer}` chunks in byte
planes (~25% smaller gzip); version 4 stores cells interleaved.

| Kind | Tile size | Purpose & aggregation |
| --- | --- | --- |
| `wind` (`WND2`) | `16 × 16` | 10 m surface vector + ascending upper-air `(heightMsl, u, v, status)` columns |
| `fine` | `64 × 64` | Fine-grid DEM elevation, MSL/AGL lift, and status/support flags |
| `lift-{stride}` | `32 × 32` | Recursive 2 × 2 lift pyramid (doubling strides from 2; stride 2 shares `fineMask`). Status precedence: `outside` if `outside > covered`; else `unavailable` if `unavailable > valid + noLift`; else `valid` if `valid > 0 && valid >= noLift`; else `no-lift` |
| `field-{layer}` | `64 × 64` | Native scalar pyramids per `FIELD_ENCODINGS`. Continuous fields aggregate 2 × 2 by `mean`, `max`, or `min` (`precip-rate` carries [storm levels](science.md#storm-bolts) in flags; `visibility` min-pools fog pockets); `cloud-cover-total` and `cloud-cover-low` (`cover`) pack native mean and peak `%` into low and high bytes with 6-bit valid share ([cloud cover](science.md#cloud-cover)); `star-rating` and `surface-lcl-msl` aggregate directly from native cells ([cloud base](science.md#cloud-base)) |
| `field-overview-terrain-m` | `64 × 64` | Terrain elevation in metres MSL under the AGL wind overview |
| `overview-{stride}` | `32 × 32` | Per-height planar `i16` wind chunks (`mode × tiles + tile`). v4–5 carry 12 modes (surface, 10 AGL, top of lift); v6 appends 12 MSL heights (24 total) aggregated from exact native counts |

## Colour and interpolation

The [Classic theme](../apps/preview/src/themes/README.md) uses the published
lift palette and colours MSL no-lift cells at stored ground elevation. Other
themes clear those cells. AGL no-lift cells, missing values and areas outside
coverage stay clear. See [lift-colour.ts](../apps/preview/src/features/lift-map/lift-colour.ts)
and [sampling](science.md#reconstruction-and-storage).
