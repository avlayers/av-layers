# Reading the forecast

Each build packages one model run's map tiles, point samples, and metadata. Tiles
and point queries evaluate the same grids and interpolation rules.

## Layers and missing values

- `usable-lift-msl`: estimated usable thermal top in metres above mean sea
  level.
- `usable-lift-agl`: usable depth in metres above ground. The descriptor names
  `model-AGL` for native model ground or `terrain-AGL` for the prepared surface
  elevation. Current fine grids use Copernicus GLO-90, a digital surface model
  that includes vegetation and buildings.
- `precip-rate`: liquid-water-equivalent interval mean in mm/h. GFS, RRFS and
  HRDPS recover accumulated `APCP` (`APCP-Accum1h_Sfc` on HRDPS); ICON-EU
  and ICON recover accumulated `TOT_PREC`; av-wrf publishes the producer window rate
  `precip_mm_hr`.
- `cloud-cover-total` and `cloud-cover-low`: cloud cover in percent. Finite
  values from 0 through 100 are valid, including a boundary tolerance of
  0.0001. The stored sample keeps the original number. A value farther outside
  that range is unavailable.
- `cape-jkg`: CAPE in J/kg. Zero and every larger finite value are valid. A
  value from -1.5 up to 0 reads as 0 (HRDPS writes -1 where no parcel is
  buoyant); a lower value is unavailable.

Missing cells stay unavailable and the sample value is null. An unavailable
cloud field leaves precipitation and CAPE on their own statuses. These four
fields remain available on night frames. Each model's layer descriptor carries
a `definition` for the source parameter, level, parcel, or producer contract.
Samples carry the value and status.

Each build's manifest descriptors list its available layers and delivery.
[Native fields](../packages/contracts/src/layers.ts) add lift, flux,
surface, cloud, stability and wind samples. Map layers carry palettes; native
scalar channels use point queries. Maps draw `precip-rate` from its
[`field-precip-rate`](#numeric-wind-map-data) map data. Builds published before
that change list `precip-rate` with the `rain` palette, and the API serves their
tiles until those builds expire.

GFS, RRFS and HRDPS use surface CAPE and valid-time 10 m gusts (`GUST` or
`GUST_AGL-10m`); HRDPS masks the `CAPE_Sfc` sentinel `-999` as unavailable; its `-1` (no buoyant parcel), like any negative CAPE, reads as 0. ICON-EU and ICON use
mixed-layer `CAPE_ML` and the 10 m interval maximum `VMAX_10M`. GFS and RRFS
star builds also read most-unstable CAPE (`CAPE:255-0 mb above ground`), and RRFS
star builds the hourly maximum lightning threat (`LTNG:entire atmosphere`, UPP
LTG3), for [storm bolts](science.md#storm-bolts) only. RRFS mean
sea-level pressure uses the Eta reduction (`MSLET`). See the
[model registry](../packages/contracts/config/models.json) for the source fields
and levels behind each layer.

Every sample carries a status:

- `valid`: finite numeric value.
- `no-usable-lift`: daytime column solved to no usable lift, or the cell is in
  darkness across the frame's interval and valid time
  (`solarElevation <= minimumSolarElevationDeg`, support `0`). Public MSL value
  is `null`; AGL value is `0`.
- `unavailable`: required inputs are missing or invalid, or the selected surface
  lacks the frame. Value is `null`.
- `outside-domain`: coordinate falls outside the product's coverage mask. Value
  is `null`.

Each layer tracks its own input masks independently, so missing thermal inputs
leave `precip-rate` valid and vice versa. Sample responses also report
`interpolated` and bitmask `support` flags from the contributing grid cells.

## Coverage and resolution

The [configured models](reference.md#configured-models) define coverage,
subdivision factors and tile zooms. Coverage intersects cell footprints with
pinned Natural Earth polygons and includes a separate 1-cell interpolation halo.
Source receipts are emitted by the [native coverage generator](../scripts/masks/build_masks.py)
and [fine coverage generator](../scripts/masks/build_fine_masks.py).

Version-5 manifests assign each layer to one surface. Lift uses the fine
terrain-column surface; weather scalars use the native surface. Each surface
pins its grid, coverage and sample shards. A sample value's `surfaceId` identifies
its grid and ground reference. Output masks select coverage; halo cells supply
boundary contributors. No-lift and unavailable values retain their selected
surface's status. Missing advertised assets fail the request.

ICON-EU's and ICON's native surfaces use their configured regular output grids. The
[source adapter](../apps/batch/src/split-grib/README.md) selects one triangular-mesh
column for each output cell before terrain refinement and point interpolation.

## Time and retention

- `cycle`: upstream model initialization time (UTC).
- `validTime`: forecast valid time (UTC).
- `intervalStart` / `intervalEnd`: trailing flux and precipitation window (UTC);
  HRDPS fluxes are snapshots at `validTime`, so for HRDPS the window describes
  precipitation only.
- `createdAt` / `ageSeconds`: build creation timestamp and elapsed seconds since
  the build started.

[Model settings](../packages/contracts/config/models.json) own forecast windows
and source intervals.
Current products emit native weather and profiles through the complete
selected horizon, including night. Precipitation retains its trailing interval
at night. GFS hour 27 covers f026–f027: the precipitation rate is the
one-hour mean recovered from the reset-bucket accumulation, and an amount for
that frame is the rate multiplied by one hour. GFS maps end at 72 h
(`mapEndHour`); its native samples and profiles continue 3-hourly to 168 h for
the outlook. From hour 75 the GFS source interval is three hours, and the
amount uses that duration: f075 reads the 72-75 h record, and f078 subtracts it
from the 72-78 h record. GFS outlook frames from 75 h use 3 h means; they catch
showers between frames but dilute short downpours. Surface heat fluxes are 3 h
trailing means too, so the frame-maximum flux on a clear day reads about
5-14 % low and about 1.5 h late (convective velocity about 2-5 % low). `mapFrameCount` selects the tiles and fine-lift prefix; native samples and
profiles cover the complete frame axis.
`regional-daylight` builds follow the [daylight selection rule](science.md#input-fields).

`/profile` echoes the requested `lat` and `lon` and identifies the nearest
covered native grid cell in `cell`. Each frame's `layers` and `profile` come
from that cell, and `derived` uses those same scalars and levels. `/sample`
and `/samples` evaluate the requested coordinates. The windgram uses these
point samples for map lift. [Point products](../packages/contracts/src/point-products.ts)
owns the wire contract and page budgets.

API freshness and the map notice use the last rendered frame's `validTime`.
The full point forecast uses the complete frame axis. Historical frames remain
viewable until the build's `expiresAt` deadline. See [operations](operations.md)
for publication and expiry rules.

## On-disk format

Each published build writes immutable objects under `builds/{model}/{buildId}/`
and updates `catalog/{model}/latest.json`. Format and descriptor changes follow
the 7-day `N` / `N-1` retention policy in
[extensions](extensions.md#change-an-on-disk-format-or-descriptor).

| Object family | R2 key pattern | Version / format | Layout & schema owner |
| --- | --- | --- | --- |
| Model pointer | `catalog/{model}/latest.json` | `version: 1` | `latestBuildId` and `retained[]` (`RETENTION_DAYS = 2`); [publication.ts](../packages/contracts/src/publication.ts) |
| Build manifest | `builds/{model}/{buildId}/manifest.json` | `version: 5` | `frames`, `mapFrameCount`, `surfaces` (`fine`, `native`), `artifacts`, optional `mapData`, `descriptors`; [publication.ts](../packages/contracts/src/publication.ts) |
| Provenance index & frames | `builds/{model}/{buildId}/provenance.json`, `provenance/{frame}.json` | `version: 2`, frame `version: 1` | Frame index with per-frame `sha256` and `bytes` referencing upstream GRIB2/Zarr receipts; [publication.ts](../packages/contracts/src/publication.ts) |
| Sparse coverage | `coverage/{coverageHash}/{manifest.json,sparse.bin,tiles.bin}` | `version: 2`, `SCV1` (`0x31564353`) | `16 × 16` block index (`blockIds`, `offsets`) with 32-byte `output` and `halo` bitsets per block, plus packed zoom tile bitsets; [sparse-coverage.ts](../packages/contracts/src/sparse-coverage.ts) |
| Prepared sparse terrain | `terrain/prepared/{hash}/{manifest.json,elevation-{i}.f32,valid-{i}.u8}` | `version: 2`, `layoutVersion: 1` | Active-cell `Float32` EGM2008 elevations and `Uint8` validity masks in `SparseCoverage` offset order; [sparse.ts](../apps/batch/src/terrain/sparse.ts) |
| Scalar sample shards | `builds/{model}/{buildId}/surfaces/{surfaceId}/samples/g{group}-b{shard}.bin` | `frame-group-block-shards-v1` | `16 × 16` blocks with `+1` right/bottom seam (`17 × 17` interior cells), 5-byte cell records (`f32 value`, `u8 flags`) across `group.frameCount × surface.layers.length` channels; [sample-pack.ts](../packages/forecast/src/sample-pack.ts) |
| Native profile shards | `builds/{model}/{buildId}/surfaces/{surfaceId}/profiles/g{group}-b{shard}.bin` | `native-column-profile-v1` | Same `16 × 16` block/seam geometry; `8 + 14 × levelCount` bytes per cell-frame (`i16 terrainM`, `u16 count`, `u8 status`, `u8 version = 1`, `u16 sfcPressureDecaPa`, and `levelCount` ascending 14-byte levels); [profile-pack.ts](../packages/forecast/src/profile-pack.ts) |
| Map raster archives | `builds/{model}/{buildId}/{layer}/{frame}.pmtiles` | PMTiles v3 (`256 × 256` lossless WebP) | Rendered for `renderedLayers(manifest.layers)` across the `mapFrameCount` prefix, to the artifact's `maxZoom` when present (builds with map-data keep a pyramid 2 zooms short) or else the surface's `coverage.maxZoom`; [render.ts](../apps/batch/src/render.ts) |
| Numeric wind map data | `builds/{model}/{buildId}/map-data.json`, `map-data/{frame}.json`, `map-data/{frame}/{kind}-{page}.{bin,idx}` | Root `version: 1`, frame `version: 6` (`4` and `5` on older builds) | Equal-sized `wind` (`WND2`), `fine`, `overview-{stride}`, `lift-{stride}` and `field-{layer}` chunks (byte planes from version 5, MSL overview modes in version 6) with 32-byte SHA-256 index entries; [wind-data.ts](../packages/contracts/src/wind-data.ts) |

### Historical archive format (`windy-av-archive`)

[`apps/archive`](../apps/archive/README.md) writes append-only objects (`If-None-Match: "*"`) into the dedicated archive bucket:

| Object family | R2 key pattern | Version / format | Layout & schema owner |
| --- | --- | --- | --- |
| Publication ledger & receipts | `ledger/v1/{env}/{model}/segments/{epoch}-{firstSeq}-{lastSeq}.json`, `confirmed/{epoch}-{seq}-{buildId}.json` | `version: 1` | Monotonic pointer activation segments (10-digit zero-padded sequence bounds) and live API confirmation receipts; [publication.ts](../packages/contracts/src/publication.ts), [ledger.ts](../apps/archive/src/ledger.ts) |
| Ledger checkpoints | `ledger/v1/{env}/{model}/checkpoints/seq-{reverseRevision}.json.zst` | `version: 1` | [Activation cursors, receipts and build states](../apps/archive/src/ledger-checkpoint.ts) |
| Self-describing rosters | `rosters/v1/{env}/coords/{rosterHash}.json.zst`, `attribution/{attributionHash}.json.zst`, optional `stations-active.json` | `version: 1`, Zstd JSON (`stations-active.json` plain JSON) | Canonical Morton-sorted coordinates and content-addressed `probes`, `stations`, `pge`, and `osm` attribution; [cycle.ts](../apps/archive/src/cycle.ts) |
| Generation point extracts | `runs/{env}/{model}/{buildId}/{generationHash}/{manifest.json,descriptors.json,points.json.zst}` | `version: 1`, Zstd JSON parts | Covered point samples (`<= 48 MiB` uncompressed per part, optional `points-part-{i}.json.zst`) and verified frame intervals; [extract.ts](../apps/archive/src/extract.ts) |
| Native donor profiles | `profiles/v1/{env}/{model}/{buildId}/gen-{generationHash}/{manifest.json,profiles.json.zst}` | `version: 1`, Zstd JSON parts | Deduplicated output-filtered native columns (`<= 48 MiB` uncompressed per part, optional `profiles-part-{i}.json.zst`) and same-donor `DERIVED_LAYERS` scalars; [profiles.ts](../apps/archive/src/profiles.ts) |
| Regional WRF full grids | `grids/v1/{env}/{model}/{buildId}/{grid-archive.json,manifest.json,provenance.json,shards/...}`, `assets/{coverage,terrain}/{hash}/...` | `version: 1`, planar Zstd | Self-contained 5-byte planar-transposed Zstd shards and content-addressed coverage/terrain for clean-room restore; [grids.ts](../apps/archive/src/grids.ts) |
| Compacted partitions | `compacted/v1/{env}/{model}/{partitionKey}/gen-{compactionId}/{manifest.json,part-{i}.json.zst}`, `catalog/seq-{seq}.json` | `version: 1`, Zstd JSON | Morton-sorted parts (`<= 128 MiB`) and monotonic immutable catalog sequence pointers; [compact.ts](../apps/archive/src/compact.ts) |

## Numeric wind map data

Hosted forecast builds (dispatched by av-clock or av-wrf) and local builds with
`AV_NUMERIC_WIND=true` publish verified binary wind fields
alongside map rasters (`mapData` on the manifest and retained pointer). Non-numeric
builds omit `mapData` and return HTTP `409 product-unavailable` on `/data/...`.
[wind-data.ts](../packages/contracts/src/wind-data.ts) owns the wire contract:

- `GET /v1/models/{model}/runs/{buildId}/data/{frame}` returns a JSON
  `WindFrameDescriptor` (`version: 6`, or `4`–`5` on older builds; `tileSize: 16`, `fineTileSize: 64`,
  `levels`, `wind`, `fine`, optional `overview`, the `lift` pyramid (each level with
  `stride`, optional `mask` and `shards`), `fields` from version 5 (one scalar pyramid per
  layer with `scale`, `offset`, `levels` and `shards`), and optional canonical base64
  bitsets `windMask` / `fineMask`). When a mask is present, bit `i` (`bytes[i >> 3] & (1 << (i & 7))`)
  marks whether logical row-major tile `i` intersects active coverage; all-outside
  tiles are omitted and compact slot `s` maps to the `s`-th set bit.
- `GET /v1/models/{model}/runs/{buildId}/data-layout` returns the `FrameLayout` that
  every frame descriptor of the build shares once `frame` and the shard digests
  are removed, or `404` when frames differ. Clients plan chunk requests for any
  frame from it; chunk reads are still verified against each frame's digests.
- `GET /v1/models/{model}/runs/{buildId}/data/{frame}/{kind}/{tile}` returns raw
  `application/octet-stream` bytes for `kind` in `wind`, `fine`,
  `overview-{stride}`, `lift-{stride}` or `field-{layer}`. `{tile}` is either a single compact
  slot (`0`) or a contiguous single-page inclusive span (`start-end`, up to `1 MiB`
  and `64` chunks). A `200` chunk response is gzip-compressed on send.
  Each page stores up to `512` equal-sized chunks in `{kind}-{page}.bin` paired
  with `512 × 32`-byte SHA-256 digests in `{kind}-{page}.idx`.

Little-endian binary chunk layouts:

- `wind` (`WND2`): 12-byte header (`u32 magic = 0x32444e57`, `u16 version = 1`,
  `u16 levels`, `u32 columns = tileSize²`), followed for each column by a 9-byte
  10 m surface vector (`f32 u`, `f32 v`, `u8 status`) and `levels` ascending
  13-byte upper-air records (`f32 heightMsl`, `f32 u`, `f32 v`, `u8 status`).
- `fine`: `fineTileSize²` 10-byte cells (`i16 terrainM`, `u16 liftMsl`, `u16 liftAgl`,
  `u8 mslFlags`, `u8 aglFlags`, `u8 packed = terrainStatus | (outputBit << 4)`, `u8 0`).
  Stored lift is `round(metres) + LIFT_VALUE_OFFSET` (1000) and 0 when the status is unavailable or
  outside; each flags byte holds the status in bits 0–1 and support bits 2–7. A
  lift or terrain value the encoding cannot hold is written as unavailable.
- `lift-{stride}`: doubling strides from 2 until one tile covers the fine grid. Each
  tile is `32 × 32` cells of 6 bytes (`u16 liftMsl`, `u16 liftAgl`, `u8 mslFlags`,
  `u8 aglFlags`). A level-2 cell aggregates 2 × 2 fine cells; each higher level
  aggregates 2 × 2 cells of the level below, so a cell is a mean of means, not
  a direct mean over `stride × stride` fine cells. Each layer is aggregated on
  its own: outside inputs (including halo fine cells without the output bit and
  cells past the grid edge) win only when they outnumber covered ones. Among
  covered inputs, unavailable wins when it outnumbers valid and no-lift
  together; otherwise valid wins unless no-lift inputs outnumber it, and
  no-lift wins after that. A valid cell keeps
  the support bits held by at least half of its valid inputs. A level tile is
  stored when it covers any stored fine tile. Level 2 tiles are the fine tiles,
  so level 2 never carries a `mask` and uses `fineMask`; higher levels carry
  their own `mask` when they are sparse.
  The preview's lift map reads the coarsest level whose cells are at most two
  screen pixels (fine tiles when no `lift-{stride}` level is that fine), keeps a
  level up to 2.5 pixels a cell while zooming, and steps coarser while the
  fetched set would pass 1 MiB or the mosaic 2 MiB.
- Versions 5 and 6 store each `fine` and `lift-{stride}` chunk as byte planes: byte 0
  of every cell in row-major order, then byte 1 of every cell, and so on. The
  cell layouts above are unchanged; only the byte order changes, which compresses
  about a quarter smaller. Each chunk's SHA-256 covers its stored (planar) bytes.
  Version 4 stores the cells interleaved. The API and clients read versions 4–6,
  so the API and preview deploy before the batch publishes a newer version.
- `field-{layer}` (versions 5–6): a native-grid scalar layer the batch publishes as
  values, one per [`FIELD_ENCODINGS`](../packages/contracts/src/wind-data.ts) entry
  (today `precip-rate`, `thermal-velocity`, `bl-convergence`, `bl-w`,
  `star-rating`, `wind-gust-10m`, `cape-jkg` and `surface-lcl-msl`; launch marks
  read the gust, nothing draws it, CAPE or the surface LCL yet). The descriptor's `fields`
  entry gives `layer`, `scale`, `offset`, its pyramid `levels` (strides doubling
  from 1, each with an optional `mask`) and one `shards` list for the whole
  pyramid: chunk ids run level after level, finest first, so stride `s` starts
  after every stored tile of the finer levels (`fieldLevelOffsets`). Each chunk is
  `64 × 64` cells of 3 bytes (`u16 stored`, `u8 flags`) in byte planes, with
  `stored = round(value × scale) + offset` and 0 where the status is unavailable or
  outside. Native tiles are stored when they hold an acquired cell; a level tile
  when it covers a stored tile below. Cells outside the output coverage are
  outside. Each coarser cell takes its status from 2 × 2 cells as the lift pyramid
  does, and its value by the entry's `aggregate`: the mean of the valid cells, or
  `max`, the most positive valid cell, so a thin ascent line beside a sink survives.
  `precip-rate` cells carry a storm level in flag bits 2–3 (`PRECIP_STORM_MASK`):
  0 none, 2 a thunderstorm, 3 a thunderstorm with model lightning (RRFS)
  ([storm bolts](science.md#storm-bolts)); 1 is reserved. Coarser cells keep the
  mean rate and take the strongest level of their covered cells, so a coarse cell that is unavailable can still carry a
  level: read it from the flags, not the value. Sample packs and `/samples` never
  carry the level.
  `surface-lcl-msl` cells (1 m, offset 1,000) carry the [cloud base](science.md#cloud-base)
  tier in bits 2–3 (`CLOUD_TIER_MASK`: 0 blue, 1 maybe, 2 cumulus, 3 spreads out),
  a hilltop bit 4 (`CLOUD_HILLS`) and a land bit 5 (`CLOUD_LAND`). Every level
  reads the native cells under each cell, as `star-rating` does: cumulus where
  half the valid cells have it (spreads out where half of those spread), else
  maybe where cumulus and maybe reach half; the base is the mean of that tier and
  above; hilltop and land as in [cloud base](science.md#cloud-base). Sample packs
  and `/samples` never carry these bits.
- `overview-{stride}`: one chunk per `32 × 32` tile and wind height. Versions 4
  and 5 carry `12` modes: `0` = `surface`, `1..10` = fixed AGL heights
  `20, 100, 250, 500, 750, 1000, 1500, 2000, 3000, 4000 m`, and `11` = top of lift.
  Version 6 appends `12` fixed MSL heights (`12..23` =
  `100, 250, 500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 4500, 5500 m MSL`, `24` modes in all), storing
  cells at or below fine DEM terrain or below an intact wind column's lowest valid
  level with status `1` (`no-usable-lift`), and resolving every pyramid stride from
  exact native-cell counts and sums.
  Chunk id is `mode × tiles + tile`, so a client fetches only the height it
  draws; `tiles` is `⌈⌈width / stride⌉ / 32⌉ × ⌈⌈height / stride⌉ / 32⌉` of the
  native grid. Each chunk is three planes: `i16` u, `i16` v (little-endian,
  `0.01 m/s`) and a `u8` status plane, `5,120` bytes. A valid value outside
  `±327.67 m/s` is stored as unavailable. Status uses the layer status codes
  (`0` valid, `1` no lift, `2` unavailable, `3` outside), and a cell that is not
  valid holds zero for u and v.

## Colour and interpolation

[layers.ts](../packages/contracts/src/layers.ts) defines palette thresholds,
colours, and legend labels, which are snapshotted into each build manifest.
MSL maps colour known no-lift cells at their stored ground elevation, including
at night. AGL maps leave no-lift cells and nonpositive values clear. Unavailable
and outside-domain cells remain clear in both views. Point status distinguishes
these cases; high terrain colours alone do not imply usable height above ground.

When all four surrounding grid cells are valid (or `no-usable-lift` on lift
layers), the sampler interpolates bilinearly; if any contributor is missing, it
returns the nearest cell's value and status. Above-ground wind interpolation
renormalizes across valid above-ground native donors when adjacent steep terrain
places a neighbouring donor's lowest level above the target MSL height. See
[science and sampling](science.md) for exact rules.
