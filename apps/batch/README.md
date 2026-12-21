# `@av/batch`

Builds v5 forecast manifests, numeric `map-data` chunks, point samples, and
atmospheric profiles.

```sh
AV_NUMERIC_WIND=true pnpm forecast --model gfs --out output --cache-dir .cache/gfs \
  --terrain-catalog-ref output/terrain-catalog-ref.json --terrain-store-dir .cache/terrain
pnpm test apps/batch
pnpm test:integration apps/batch
```

Prints the manifest path under `output/builds/gfs/`. Pass `--cycle` for a
specific UTC run; omit `--terrain-store-dir` to read terrain from R2. Full local
workflow and `capacity` / `input:proof` examples live in
[local development](../../docs/development.md#build-a-real-forecast) and the
[CLI reference](../../docs/reference.md#batch-cli).

`pnpm capacity` exits `1` over budget; bad flags, commands, or models exit `2`.
The manifest's `metrics` record capacity, elapsed time and peak RSS.

## Parallel builds

[forecast.yml](../../.github/workflows/forecast.yml) selects models.
[forecast-model.yml](../../.github/workflows/forecast-model.yml) prepares
terrain, freezes the plan and dispatches one job per frame group. Workers
upload map data, samples and profiles. Assembly verifies receipts before
publication.

```mermaid
flowchart LR
  terrain[Prepare or validate terrain] --> plan[Resolve cycle and frame groups]
  plan --> shards[Build frame groups]
  shards --> publish[Verify receipts and publish]
  publish --> api[Verify live API]
```

[identity.ts](src/identity.ts) hashes producer source bytes, including comments.
[Resume](../../docs/operations.md#resume-a-build) requires the same producer
content and dirty state.

## Source layout

- [src/providers.ts](src/providers.ts): selects and normalizes weather source
  adapters ([indexed-grib](src/indexed-grib/README.md),
  [split-grib](src/split-grib/README.md), [wrf-zarr](src/wrf-zarr/README.md)).
- [src/terrain/](src/terrain/README.md): Copernicus GLO-90 import and sparse DEM
  preparation.
- [src/ridge/](src/ridge/README.md): static terrain responses for Ridge.
- [src/whole-domain/frames.ts](src/whole-domain/frames.ts): derives and packs
  layers.
- [src/parallel.ts](src/parallel.ts) & [src/build-receipts.ts](src/build-receipts.ts):
  plans/assembles shards and verifies uploads.
- [src/publication.ts](src/publication.ts): validates objects and commits the
  latest pointer.
- [src/capacity.ts](src/capacity.ts): build memory and storage budgets.
