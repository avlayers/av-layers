# `@av/contracts`

The schemas, models, layers, grids and palettes that the batch, the API and the
browser share. The [airspace contract](src/airspace.ts) defines tile keys,
properties and altitude bounds for readers and publishers.

```ts
import { manifestV5Schema, type ManifestV5 } from '@av/contracts/publication';

export function parseManifest(json: string): ManifestV5 {
  return manifestV5Schema.parse(JSON.parse(json));
}
```

The [model configuration](config/models.json) sets each model's source, grid,
coverage, forecast window and build size. Frame hours, map end and shard counts
derive from it. Run `pnpm docs:generate` after a change.

[Data](../../docs/data.md) describes the published formats and units,
[extensions](../../docs/extensions.md) the steps for a new model or layer.
