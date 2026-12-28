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

[av-clock](https://github.com/avlayers/av-clock) dispatches GRIB builds.
[av-wrf](https://github.com/avlayers/av-wrf) dispatches each
[committed WRF cycle](extensions.md#publish-an-external-cycle). See
[operations](operations.md#publish-a-forecast) for manual runs.

## Workspace map

- [apps/archive](../apps/archive/README.md): historical ledger drain,
  point/profile extraction, and WRF grid archival.
- [apps/batch](../apps/batch/README.md): source acquisition, forecast builds,
  validation, uploads, and cleanup.
- [apps/api](../apps/api/README.md): HTTP routes, R2 reads, and caching.
- [apps/mcp](../apps/mcp/README.md): forecast tools for AI assistants over MCP,
  reading the API through a service binding.
- [apps/tiles](../apps/tiles/README.md): first-party satellite imagery tile
  router with regional and seasonal cascades, Origin enforcement, rate limiting,
  and Workers Cache.
- [apps/preview](../apps/preview/README.md): standalone MapLibre GL map and
  `/launches` pages.
- [apps/web](../apps/web/README.md): the redesigned web app (v2), deployed with
  `apps/preview` until [the swap](swap.md).
- [packages/contracts](../packages/contracts/README.md): wire schemas, model and
  layer definitions, grids, and palettes.
- [packages/client](../packages/client/README.md): pinned API requests, map
  transport, point series controllers, and the route method.
- [packages/forecast](../packages/forecast/README.md): frame derivation, terrain
  columns, grid sampling, and sample-pack layout.
- [packages/solar](../packages/solar/README.md): solar position, sunrise/sunset,
  and grid daylight checks.
- [packages/thermodynamics](../packages/thermodynamics/README.md): dry-air
  thermodynamics and parcel equations.
- [packages/soaring](../packages/soaring/README.md): convective depth, thermal
  velocity, convergence, and star ratings.
- [packages/xc](../packages/xc/README.md): multi-polar space-time XC reach
  solver and multi-mode task turnpoint optimizer.
- [packages/windgram](../packages/windgram/README.md): Windgram, Sounding,
  Meteogram, and route profile charts.
- [packages/versions](../packages/versions/README.md): deployed apps, shared
  storage keys and link defaults.

Packages of `apps/web`. Each imports only from those above it; `map`, `ui` and
`sample` do not import each other ([lint-layers.ts](../scripts/lint-layers.ts)):

- [packages/tokens](../packages/tokens/README.md): colours, sizes, fonts, colour
  scales and icons.
- [packages/sky](../packages/sky/README.md): lift, clouds and wind of a forecast
  hour, and their drawings.
- [packages/pilot](../packages/pilot/README.md): verdicts against the limits of a
  pilot, glides and routes.
- [packages/feed](../packages/feed/README.md): forecasts, map layers, launches,
  terrain and airspace behind one interface.
- [packages/map](../packages/map/README.md): map, gestures and 3D view.
- [packages/ui](../packages/ui/README.md): buttons, sliders, marks and panes.
- [packages/sample](../packages/sample/README.md): an invented week for tests and
  the demo.

## Following a forecast request

Use [contracts/paths](../packages/contracts/src/paths.ts) for model, run and
frame paths, including offline lookups. The [API route table](../apps/api/src/routes.ts)
owns paths, rate limits and OpenAPI metadata. The
[client](../packages/client/README.md) reads pinned forecasts, decodes launch
tiles and places field tiles for the map and MCP. Each caller owns its cache
and how it handles missing data.

### Choosing weather inputs

Start with the pinned build and the information the caller needs. Match
the grid, hours, units, status flags and sampling rule before reusing a
copy. [Contracts](../packages/contracts/README.md) own shared formats and
grid rules. Keep forecast decisions in the domain package and storage I/O
in the app that serves or publishes the data.

| Caller needs | Entry point | Source and limits |
| --- | --- | --- |
| Map tiles or a multi-hour download | [Map reads](../apps/api/src/wind-data.ts) and [series](../apps/api/src/wind-series.ts) | The series copy rearranges published map chunks by hour. Native wind still comes from frames. |
| Point values, profiles or launch weather | [Forecast](../packages/forecast/README.md) and [sampling rules](../packages/contracts/src/sample-reduction.ts) | Sample and profile shards preserve their own grids and levels. [Profiles](../apps/api/src/profile.ts) also consult fine terrain. The [launch file](operations.md#launch-file) precomputes a subset for named sites. |
| Weather along a route | [Route packs](../packages/contracts/src/route-pack.ts) via [the client](../packages/client/src/client-api.ts) | The [API](../apps/api/src/route-pack.ts) reads sample shards by block and day. Version 2 preserves native categorical donors on a fine grid. |
| XC reach or suggested tasks | [Client XC](../packages/client/src/client-xc.ts) on demand and [XC lattice](../packages/xc/src/lattice.ts) | Reach and suggestions use the same weather reduction. The [estimate](../apps/api/src/xc-estimate.ts) can use compact inputs, eligible series chunks or frames. |

The [compact XC cells](../packages/xc/src/route-inputs.ts) preserve the
inputs to that reduction. Pooled extrema and two wind levels cannot recover
individual sample cells or a vertical profile. Both front ends can draw
the suggested task from one estimate. Detailed preview weather still needs
the route packs.

The [weather ownership review](https://github.com/avlayers/av-layers/issues/1606)
tracks differences in build admission, route pack validation, donor choice
and copy retention.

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
model levels). [frame.ts](../packages/forecast/src/frame.ts) derives native
diagnostics. [terrain-column.ts](../packages/forecast/src/terrain-column.ts)
solves both lift layers together on the fine grid.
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
- **[Lift delivery](operations.md#lift-map-delivery)** uses numeric `map-data`.
- **Publication**: [apps/batch](../apps/batch/README.md) verifies all objects
  and receipts, commits the model's latest-build pointer with compare-and-swap
  under per-environment/model concurrency locks, and verifies live API serving
  ([operations](operations.md)). After publication, the
  [series workflow](../.github/workflows/forecast-series.yml) builds the
  [download series](operations.md#series-copy), [launch file](operations.md#launch-file),
  [XC reach and compact inputs](operations.md#xc-file). A separate workflow
  drains the [archive](operations.md#forecast-archive).

## Terrain preparation

[Terrain inputs](../apps/batch/src/terrain/README.md) import Copernicus GLO-90
COGs into an immutable global R2 catalog and prepare reusable sparse DEM arrays
per model grid. [prepare.ts](../apps/batch/src/whole-domain/prepare.ts) freezes
sparse coverage and DEM hashes in the build plan;
[`@av/forecast/refinement`](../packages/forecast/src/refinement.ts) reconstructs
native columns over those DEMs ([science](science.md#terrain-columns)).
[Ridge](../apps/batch/src/ridge/README.md) uses separate, static Mapterhorn
response tiles. The browser combines them with each hour's forecast wind.

## Serving and clients

[apps/api](../apps/api/README.md) serves immutable build assets through Workers
Cache and reads R2 on misses within [serving budgets](serving-budgets.md)
([wrangler.json](../apps/api/wrangler.json)).

Clients pin a `buildId`, read layer/frame descriptors from the manifest via
[`@av/client`](../packages/client/README.md), and use
[model-options.ts](../packages/contracts/src/model-options.ts) for browser model
lists. See [development](development.md) for local fixtures and
[extensions](extensions.md) to add a model, layer, or grid.
