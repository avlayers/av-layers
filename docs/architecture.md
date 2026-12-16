# Architecture

The batch app downloads weather data and builds forecast files. A Cloudflare
Worker serves those files from a private R2 bucket to the standalone map and
API clients.

```mermaid
flowchart LR
  sources["Configured weather sources"] --> batch["Batch builder"]
  batch --> files["Map data, point data<br/>and manifest"]
  files --> r2["Private R2 bucket"]
  r2 --> api["API Worker"]
  api --> clients["Preview and<br/>API clients"]
```

Models share the build and serving pipeline. [av-clock](https://github.com/avlayers/av-clock)
starts each model's build once its upstream cycle is published; manual runs can
target one model. Whole-domain lift
surfaces share each model's cycle, timeline, publication and URLs. See
[deployments](status.md) for live apps and workflow runs.

## Workspace map

- [apps/archive](../apps/archive/README.md): isolated historical ledger drainer
  and forecast point/grid extractor.
- [apps/batch](../apps/batch/README.md): source downloads, forecast builds,
  validation, uploads, and cleanup.
- [apps/api](../apps/api/README.md): HTTP routes, R2 reads, and caching.
- [apps/preview](../apps/preview/README.md): standalone MapLibre map.
- [packages/contracts](../packages/contracts/README.md): wire schemas, model and
  layer definitions, grids, and palettes.
- [packages/client](../packages/client/README.md): pinned API requests, raster
  transport, and shared map and point controls.
- [packages/forecast](../packages/forecast/README.md): whole-frame calculations,
  grid sampling, and the numeric file format.
- [packages/solar](../packages/solar/README.md): solar position, sunrise/sunset,
  and grid daylight checks.
- [packages/thermodynamics](../packages/thermodynamics/README.md): dry-air
  thermodynamics and parcel equations.
- [packages/soaring](../packages/soaring/README.md): convective depth, thermal
  velocity, and usable lift calculations.
- [packages/windgram](../packages/windgram/README.md): point popup with a
  windgram for native profiles and a scalar chart fallback.

## Configuration and calculations

[models.json](../packages/contracts/config/models.json) owns model identities,
source fields and URLs, grids, coverage, capabilities, forecast windows and
execution. [product.ts](../packages/contracts/src/product.ts) derives selected
hours, map end, minimum horizon and shard counts. The registry validates unique
identities and the job budget in [products.ts](../packages/contracts/src/products.ts);
the Python mask generator reads the same file. The
[indexed GRIB](../apps/batch/src/indexed-grib/README.md) and
[split GRIB](../apps/batch/src/split-grib/README.md) adapters bind each model's
source profile to its format-specific acquisition and decoding.
The [WRF Zarr](../apps/batch/src/wrf-zarr/README.md) adapter reads av-wrf's
committed native model-level arrays. Each product configures its upstream model
ID and regional geometry independently of its public catalog ID. The shared
[provider types](../apps/batch/src/provider.ts) define cycle discovery, input
proof, and acquisition sessions; [providers.ts](../apps/batch/src/providers.ts)
selects the configured source protocol.

```mermaid
flowchart TB
  registry["models.json → providers.ts"] --> adapter["Configured source adapter"]
  adapter --> normalized["NormalizedFrame"]
  normalized --> frame["Shared frame calculations"]
  frame --> solar["@av/solar<br/>daylight checks"]
  frame --> science["forecast/science<br/>MSL, AGL and status flags"]
  science --> soaring["@av/soaring<br/>lift calculations"]
  soaring --> thermo["@av/thermodynamics<br/>parcel equations"]
```

Adapters return [normalized arrays](../packages/forecast/src/inputs.ts) with
units, missing-data masks, and time intervals, with a shared isobaric axis or
per-column pressures on model levels.
[frame.ts](../packages/forecast/src/frame.ts) checks daylight and runs the column
solver, deriving both lift layers from a single column evaluation.
[Method descriptors](../packages/contracts/src/methods.ts) record the inputs and
parameters in each build manifest. See [science](science.md) for the equations.

## Build and storage

[build.ts](../apps/batch/src/build.ts) runs a sequential build.
[parallel.ts](../apps/batch/src/parallel.ts) splits the frame pipeline across
workers for the hosted workflow. The [caller](../.github/workflows/forecast.yml)
selects models from the registry and invokes the reusable
[model workflow](../.github/workflows/forecast-model.yml). Each model resolves
its cycle and frame list before starting workers, then verifies their immutable
uploads and receipt partition before publication. See the
[batch guide](../apps/batch/README.md#parallel-builds) for the worker flow and
[capacity checks](../apps/batch/src/capacity.ts) for build budgets.

New builds publish `usable-lift-msl` and `usable-lift-agl` as `samples-only`
with numeric `map-data` and zero `.pmtiles` raster archives (see
[lift map delivery](operations.md#lift-map-delivery) and
[frames.ts](../apps/batch/src/whole-domain/frames.ts)). The map draws lift from
numeric `map-data` on the GPU with a CPU fallback when WebGL2 cannot run the
shader. During the temporary legacy lift-raster read window
([#478](https://github.com/avlayers/av-layers/issues/478)), `apps/api` and
`apps/preview` keep `/tiles/`, `PMTiles` directory reads, and
`legacyLiftDelivery` descriptor compatibility live for retained raster builds
and offline packs until expiry (`pnpm release:matrix`). Version-5 manifests
assign each layer to a native or fine surface with sparse coverage and bounded
sample shards. Point queries read bounded ranges per selected surface and frame
group, sharing packed fields and interpolation logic with map-data.

The build manifest lists files, SHA-256 digests, frames, layers, methods,
provenance, and expiry. Coverage bitsets mark public output cells and halo cells
used for edge interpolation; see [the data guide](data.md).

The [batch publisher](../apps/batch/README.md) lists the objects to upload from
the manifest and provenance. Publication and rollback verify coverage, numeric
packs, map-data, and any retained build's tile archives before changing the model's latest-build pointer with a
compare-and-swap write. Workflow concurrency locks
are scoped per environment and model. After pointer commit, the publisher checks
that the live API serves the new build. See [operations](operations.md) for
publication, retention, and rollback.

## Terrain preparation

[Terrain inputs](../apps/batch/src/terrain/README.md) are managed separately
from weather runs. The importer verifies and repacks Copernicus GLO-90 COGs into
an immutable global catalog in R2, and the reader prepares elevation arrays on a
target grid.

```mermaid
flowchart LR
  dem[Native DEM] --> ingest[One-time verified import]
  ingest --> terrain[Immutable terrain namespace]
  terrain --> prepare[forecast-terrain: bounded grid preparation]
  domain[Model grid and sparse coverage] --> prepare
  prepare --> inputs[Reusable R2 arrays and coverage]
  inputs --> plan[Validate cache and freeze build-plan inputs]
  plan --> workers[Local load once per shard]
  weather[Normalized native columns] --> columns[Terrain columns]
  workers --> columns
  weather --> clearance[Terrain-clearance fallback]
  workers --> clearance
  clearance --> columns
  columns --> agl[Fine MSL/AGL pack and numeric map-data]
```

The model configuration selects native-grid subdivision factors.
The hosted `forecast-terrain` step prepares or validates reusable packed DEMs
before forecast planning. [Whole-domain preparation](../apps/batch/src/whole-domain/prepare.ts)
loads the cache, freezes sparse coverage and packed DEM identities in the build
plan, and stages their files for workers. Local builds prepare missing terrain
on demand. Precipitation retains its native surface.

[`@av/forecast/refinement`](../packages/forecast/src/refinement.ts) derives
terrain-referenced MSL and AGL by reconstructing native columns over prepared
DEMs. Same-frame terrain clearance supplies unsupported-valley fallback.
[Method descriptors](../packages/contracts/src/methods.ts) bind each model's
pressure coordinate and shared parameters; [science](science.md#terrain-columns)
owns the equations. [Build admission](../apps/batch/src/capacity.ts) includes
every pack, terrain array, mapping and derive worker.

## Serving and clients

Workers Cache serves immutable map-data, series, route-pack, and legacy tile
hits before the API executes. Cache misses validate the publication and read
R2. The API caches metadata (plus PMTiles directories for retained raster
builds during the [#478](https://github.com/avlayers/av-layers/issues/478)
read window) and coalesces identical reads within the
[serving budgets](serving-budgets.md). [wrangler.json](../apps/api/wrangler.json)
configures the Worker and R2 bindings.

Clients pin a build ID for map-data, point, and legacy tile requests and read available layers,
frames, units, and palettes from the build's manifest descriptors.
[`@av/client`](../packages/client/README.md) validates v5 wire responses.
The [model options](../packages/contracts/src/model-options.ts) projection
supplies model names and defaults to both browsers.
[Local development](development.md) seeds a synthetic build into a local Worker.
See [extensions](extensions.md) to add a model, layer, or grid.
