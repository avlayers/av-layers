# `@av/contracts`

Shared Zod schemas, model and layer definitions, grid math, and colour palettes.

```ts
import { manifestV5Schema, type ManifestV5 } from '@av/contracts/publication';

export function parseManifest(json: string): ManifestV5 {
  return manifestV5Schema.parse(JSON.parse(json));
}
```

Schemas use `zod/mini` via [`@av/contracts/zod`](src/zod.ts) with English issue
messages so the API and browser validate with one schema set.

## Entry points

- [`@av/contracts/airspace`](src/airspace.ts) defines the published tile keys, properties and altitude bounds.
- [`@av/contracts/paths`](src/paths.ts) builds model, run, frame, series and history URLs
  relative to the API origin.
- [`@av/contracts/publication`](src/publication.ts): v5 manifests, pointers,
  point samples, and v2 provenance indexes.
- [`@av/contracts/models`](src/products.ts): validated source and build settings.
- [`@av/contracts/model-options`](src/model-options.ts): generated browser model
  list.
- [`@av/contracts/format`](src/format.ts), [`geometry`](src/geometry.ts), and
  [`layers`](src/layers.ts): numeric limits, projections, and layer definitions.
- [`@av/contracts/fixture-product`](src/fixture-product.ts): synthetic product
  used by `pnpm dev`.

Browser clients consume these contracts through
[`@av/client`](../client/README.md).

## Key modules

- [publication.ts](src/publication.ts): wire schemas, artifact validation, and
  surface binding (`renderedLayers`, `mapFrameCount`).
- [point-products.ts](src/point-products.ts): point batches and native profile
  responses.
- [whole-domain-grid.ts](src/whole-domain-grid.ts): subdivided grids and
  positive-weight native donor weights.
- [sparse-coverage.ts](src/sparse-coverage.ts) & [coverage.ts](src/coverage.ts):
  block masks, packed offsets, and halo validation.
- [sample-reduction.ts](src/sample-reduction.ts): interpolation, nearest-cell
  selection and sample flags.
- [wind-data.ts](src/wind-data.ts) and [wind-series.ts](src/wind-series.ts)
  cover binary map data and multi-hour downloads. The API and point client
  use the same fine terrain sample from verified map tiles in `wind-data.ts`.
- [launch-file.ts](src/launch-file.ts), [history.ts](src/history.ts) and
  [xc-file.ts](src/xc-file.ts): launch files, their kept history and XC reach
  tiles. [xc-route.ts](src/xc-route.ts) types route suggestions.
- [route-pack.ts](src/route-pack.ts) serves route previews.
  [route-weather.ts](src/route-weather.ts) groups the weather inputs for route searches.

## Configuration

- [models.json](config/models.json): source URLs, intervals, grids, coverage,
  capabilities, forecast windows, `terrainSubdivisionFactor`, and parallelism.
- [product.ts](src/product.ts) & [products.ts](src/products.ts): derive frame
  hours, map end, minimum horizon, and shard counts; validate the registry.
- [layers.ts](src/layers.ts) & [methods.ts](src/methods.ts): ordered layer IDs,
  descriptors, palettes, and calculation method definitions.
- [field-definitions.ts](src/field-definitions.ts): each model's source and
  meaning for rain, CAPE, cloud cover and visibility.

After editing configuration, run `pnpm docs:generate`. See
[extensions](../../docs/extensions.md) to add a model or layer.

```sh
pnpm test packages/contracts
```
