# Reading the forecast

What the values of a build mean, and where its files are. A build is one run of one model:
map data, point samples, profiles and metadata.

## Layers and missing values

The reference lists the [unit and method](reference.md#scalar-quantities-and-units) of each
layer, and the [layers of each model](reference.md#configured-models). Between models, one
layer can differ:

| | GFS | RRFS | HRDPS | ICON, ICON-EU, ICON-CH | WRF |
|---|---|---|---|---|---|
| CAPE of | a surface parcel | a surface parcel | a surface parcel | the mixed layer | the most unstable parcel |
| Gust | at the hour | at the hour | at the hour | maximum of the interval | at the hour |
| [Cloud bands](science.md#meteogram-cloud) | low, middle, high | low | none | low, middle, high | low |
| Visibility | yes | yes | no | no | no |

- `usable-lift-agl` counts from the Copernicus GLO-90 surface, which includes trees and
  buildings.
- `precip-rate` is a mean over the interval, with snow as water.
- Lift ends [with the daylight](science.md#input-fields). Weather and
  [hazards](science.md#hazards-cautions-night-and-bit-encoding) go on through the night.

### Sample statuses

| Status | Value | Meaning |
|---|---|---|
| `valid` | The number | |
| `no-usable-lift` | MSL `null`, AGL `0` | It is dark, or nothing rises fast enough |
| `hazard` | `null` | No stars. `star-rating-reason` names the hazard. A valid `0` is night or no thermals |
| `not-evaluated` | `null` | Convergence [left the cell out](science.md#filtering-and-terrainwave-removal) |
| `unavailable` | `null` | The source lacks a value, or the hour is not on this surface |
| `outside-domain` | `null` | Outside the model's coverage |

`interpolated` says whether cells were blended. Of the
[support bits](reference.md#status-and-support-encodings), those for cloud come from the
nearest cell and the rest from every cell in the blend.

## Coverage and resolution

A model covers the land in its grid, cut out with Natural Earth polygons, plus one ring of
cells to interpolate from. Lift lies on the finer terrain grid and weather on the model's own;
`surfaceId` names the grid and ground of a sample. A cell of ICON, ICON-EU or ICON-CH holds
the nearest column of the model's triangular mesh.

## Time and retention

- `cycle`: when the run starts
- `validTime`: the hour of the forecast
- `intervalStart`, `intervalEnd`: the window of rain and heat fluxes, which ends at the hour
  ([HRDPS fluxes differ](science.md#statistical-windows))
- `createdAt`: when the build was made. Answers carry no ages, so they stay the same through a run;
  count them from `createdAt`, `cycle` and `freshness.latestValidTime`
- `expiresAt`: until when it can be read, [two days](operations.md#publish-a-forecast)

The map can end before the samples and profiles, at `mapFrameCount`. The hours after it come
every 3 h:

- **GFS** has means over 3 h. They dilute short showers, and on a clear day
  put the peak heating 5–14 % low and about 1.5 h late, which takes 2–5 % off $w_*$.
- **ICON-CH2** has rain, fluxes and gusts of the last hour alone. The apps show the rain of the
  two hours before as unknown (v2 the gusts too), and a launch call there says `No rain data`.

`/profile` answers with the nearest covered cell of the model. `/sample` and `/samples`
[blend cells](science.md#sampling) at the coordinates.

## On-disk format

A build is written once, under `builds/{model}/{buildId}/`, shortened to `…` here. Publishing it
moves the pointer. The code owns every format, and the last column is what to search it for. To
change one, follow [the cutover](extensions.md#change-an-on-disk-format-or-descriptor).

| Objects | Key | Format |
|---|---|---|
| Pointer and retained builds | `catalog/{model}/latest.json` | `ModelPointer` |
| Manifest | `…/manifest.json` | `ManifestV5` |
| Source receipts | `…/provenance.json`, `…/provenance/{frame}.json` | |
| Point samples | `…/surfaces/{surfaceId}/samples/g{group}-b{shard}.bin` | `frame-group-block-shards-v1` |
| Profiles | `…/surfaces/{surfaceId}/profiles/g{group}-b{shard}.bin` | `native-column-profile-v1` |
| [Map data](#numeric-wind-map-data) | `…/map-data.json`, `…/map-data/{frame}.json`, `…/map-data/{frame}/{kind}-{page}.{bin,idx}` | `WindFrameDescriptor` |
| Coverage | `coverage/{coverageHash}/`, with `paged-v1/` for point reads | `SparseCoverage` |
| Terrain of a grid | `terrain/prepared/{hash}/` | |
| Terrain of the stars | `terrain/prepared/reference/{hash}/` | |
| [Ridge response](../apps/batch/src/ridge/README.md) | `terrain/ridge/{build}/` | `AVRM`, `AVRG` |
| [Series copy](operations.md#series-copy) | `series/v1/{model}/{buildId}/` | `WindSeries` |
| [Launch file](operations.md#launch-file) | `launches/v1/{model}/{buildId}.bin` | `ALW1` |
| [Launch map hours](operations.md#launch-file) | `launch-hours/v1/{model}/{buildId}/{sites}/{frame}.bin` | [`ALH1`](../packages/records/src/launch-hour.ts) |
| [Launch history](operations.md#launch-file) | `history/v1/{model}/{buildId}.{bin,json.gz}` | `ALW1` and its manifest |
| [XC file](operations.md#xc-file) | `xc/v1/{model}/{buildId}.bin` | `AXC1` |
| [Inputs for suggested tasks](operations.md#xc-file) | `route-weather/v4/{model}/{buildId}/` | `route-weather/v4` |

### Historical archive format (`windy-av-archive`)

[`@av/archive`](../apps/archive/README.md) writes each object once into a bucket of its own, as
JSON, most of it compressed with Zstandard; the WRF grids are binary. The manifest in a folder describes its files.

| Objects | Key |
|---|---|
| Ledger of publications | `ledger/v1/{env}/{model}/segments/{epoch}-{firstSeq}-{lastSeq}.json` |
| Activations checked live, builds lost | `ledger/v1/{env}/{model}/confirmed/{epoch}-{seq}-{buildId}.json`, `…/lost/{buildId}.json` |
| Points of a build | `runs/{env}/{model}/{buildId}/{generationHash}/` |
| Native profiles | `profiles/v1/{env}/{model}/{buildId}/gen-{generationHash}/` |
| Regional WRF grids | `grids/v1/{env}/{model}/{buildId}/`, `assets/{coverage,terrain}/{hash}/` |
| Places, stations and credits | `rosters/v1/{env}/` |
| Station observations | `observations/v1/{env}/{YYYY-MM-DD}/{sha256}.json.zst` |
| Ledger checkpoints | `ledger/…/checkpoints/` |

## Numeric wind map data

What the map draws, in binary tiles sent as gzip. Hosted builds always have it. Without it,
`/data/…` answers `409 product-unavailable`.

| Kind | Holds |
|---|---|
| `wind` | Wind at 10 m and at every level of the model |
| `wind-surface` | Exact 10 m vectors and statuses, as WND2 with zero upper levels |
| `wind-tol` | WND2 columns for the native top-of-lift map, including the surface and cloud-cap interpolation levels |
| `wind-tol-{x0}{x1}{y0}{y1}` | The same product with upper air limited to fixed quarters of a tile |
| `overview-{stride}` | Wind at set heights above ground and sea, for wider views |
| `fine` | Ground and lift on the terrain grid |
| `fine-top` | Top of lift in metres above sea level and its flags |
| `lift-{stride}` | Lift for wider views |
| `field-{layer}` | A weather layer, at every zoom |

The API derives `wind-surface`, `wind-tol` and `fine-top` from verified chunks on a cache miss.
The build, frame, product and tile span identify a response. A pack can include any of the
three. The source byte limit (512 KiB per pack, 1 MiB per span) includes any extra fine tiles
required for top of lift. Each requested wind tile requires at most one such tile.

`wind-tol` keeps the full decoded size. Gzip compresses runs of unused levels marked unavailable.
Trimming requires aligned regular grids with one or two fine intervals per native interval.
Inside the requested footprint, columns with incomplete terrain or lift coverage, including
unresolved seams, keep every level. The four optional digits select an inclusive rectangle
on a 4 × 4 grid in storage order. Each digit is from 0 through 3. For example, `wind-tol-1203`
keeps the middle half of columns across all rows. The whole tile uses `wind-tol` alone.
The surface always covers the entire tile. The client rounds the view and its bilinear donors
outward before selecting quarters, so neighbouring views can share URLs. Different upper-air
rectangles have distinct cache keys. A surface read can reuse any of them.
The map uses this product only for native lift sampling. Other altitudes and coarser lift maps
still need the ordinary wind columns or an overview.

A wider view merges cells while preserving the strongest ascent, gust and storm,
the poorest visibility, and the second-best stars with the share of hazards.
