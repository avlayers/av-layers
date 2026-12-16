# Architecture

The batch pipeline downloads weather data and writes immutable forecast files to
a private R2 bucket. A Cloudflare Worker serves those files to the standalone
map app and API clients.

```mermaid
flowchart LR
  sources["Configured weather sources"] --> batch["Batch builder"]
  batch --> files["Map data, point data<br/>and manifest"]
  files --> r2["Private R2 bucket"]
  r2 --> api["API Worker"]
  api --> clients["Preview and<br/>API clients"]
```

[av-clock](https://github.com/avlayers/av-clock) dispatches each model's build
once its upstream cycle publishes; manual runs can target one model. Live apps
and workflow runs are listed in [deployments](status.md).

## Workspace map

- [apps/archive](../apps/archive/README.md): historical ledger drain,
  point/profile extraction, and WRF grid archival.
- [apps/batch](../apps/batch/README.md): source acquisition, forecast builds,
  validation, uploads, and cleanup.
- [apps/api](../apps/api/README.md): HTTP routes, R2 reads, and caching.
- [apps/preview](../apps/preview/README.md): standalone MapLibre GL map and
  `/launches` pages.
- [packages/contracts](../packages/contracts/README.md): wire schemas, model and
  layer definitions, grids, and palettes.
- [packages/client](../packages/client/README.md): pinned API requests, map
  transport, and point series controllers.
- [packages/forecast](../packages/forecast/README.md): frame derivation, terrain
  columns, grid sampling, and sample-pack layout.
- [packages/solar](../packages/solar/README.md): solar position, sunrise/sunset,
  and grid daylight checks.
- [packages/thermodynamics](../packages/thermodynamics/README.md): dry-air
  thermodynamics and parcel equations.
- [packages/soaring](../packages/soaring/README.md): convective depth, thermal
  velocity, convergence, and star ratings.
- [packages/windgram](../packages/windgram/README.md): Windgram, Sounding,
  Meteogram, and route profile charts.

## Configuration and calculations

[models.json](../packages/contracts/config/models.json) owns model identities,
source fields and URLs, grids, coverage, capabilities, forecast windows, and
parallelism. [product.ts](../packages/contracts/src/product.ts) and
[products.ts](../packages/contracts/src/products.ts) validate the registry and
derive frame hours, map end, minimum horizon, and shard counts.

[providers.ts](../apps/batch/src/providers.ts) selects the configured source
adapter ([indexed GRIB](../apps/batch/src/indexed-grib/README.md),
[split GRIB](../apps/batch/src/split-grib/README.md), or
[WRF Zarr](../apps/batch/src/wrf-zarr/README.md)) implementing
[provider.ts](../apps/batch/src/provider.ts).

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

Adapters emit [normalized arrays](../packages/forecast/src/inputs.ts) with
units, missingness masks, and intervals (shared isobaric levels or per-column
model levels). [frame.ts](../packages/forecast/src/frame.ts) evaluates daylight
and runs the column solver once for both lift layers.
[methods.ts](../packages/contracts/src/methods.ts) records inputs and parameters
in each build manifest. See [science](science.md) for equations.

## Build and storage

- **Execution**: [build.ts](../apps/batch/src/build.ts) runs sequential local
  builds; [parallel.ts](../apps/batch/src/parallel.ts) shards hosted builds
  across [forecast.yml](../.github/workflows/forecast.yml) and
  [forecast-model.yml](../.github/workflows/forecast-model.yml). See
  [parallel builds](../apps/batch/README.md#parallel-builds) and
  [capacity.ts](../apps/batch/src/capacity.ts).
- **Artifacts**: v5 manifests assign each layer to a native or fine surface with
  sparse coverage (output cells plus 1-cell interpolation halo), bounded sample
  shards, numeric `map-data`, provenance, and expiry ([data](data.md#on-disk-format)).
- **Lift delivery**: new builds publish `usable-lift-msl` and `usable-lift-agl`
  as `samples-only` with numeric `map-data` and zero `.pmtiles` archives
  ([operations](operations.md#lift-map-delivery),
  [frames.ts](../apps/batch/src/whole-domain/frames.ts)). The preview renders
  `map-data` on WebGL2 with a CPU fallback. `apps/api` and `apps/preview` retain
  `/tiles/` and `PMTiles` compatibility for expiring raster builds
  ([#478](https://github.com/avlayers/av-layers/issues/478), `pnpm release:matrix`).
- **Publication**: [apps/batch](../apps/batch/README.md) verifies all objects
  and receipts, commits the model's latest-build pointer with compare-and-swap
  under per-environment/model concurrency locks, and verifies live API serving
  ([operations](operations.md)).

## Terrain preparation

[Terrain inputs](../apps/batch/src/terrain/README.md) import Copernicus GLO-90
COGs into an immutable global R2 catalog and prepare reusable sparse DEM arrays
per model grid before forecast planning.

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

[prepare.ts](../apps/batch/src/whole-domain/prepare.ts) freezes sparse coverage
and packed DEM identities in the build plan; local builds prepare missing
terrain on demand. [`@av/forecast/refinement`](../packages/forecast/src/refinement.ts)
reconstructs native columns over prepared DEMs with same-frame terrain-clearance
fallback ([science](science.md#terrain-columns)).

## Serving and clients

Workers Cache serves immutable map-data, series, route-pack, and legacy tile
hits before Worker execution. Misses validate the build and read R2 with
coalesced bounded reads ([serving budgets](serving-budgets.md)).
[wrangler.json](../apps/api/wrangler.json) configures bindings.

Clients pin a `buildId`, read layer/frame descriptors from the manifest via
[`@av/client`](../packages/client/README.md), and use
[model-options.ts](../packages/contracts/src/model-options.ts) for browser model
lists. See [development](development.md) for local fixtures and
[extensions](extensions.md) to add a model, layer, or grid.
