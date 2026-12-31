# `@av/batch`

Builds a forecast: reads a weather model, solves lift on fine terrain, and writes
map data, point samples and profiles behind one manifest.

```sh
AV_NUMERIC_WIND=true pnpm forecast --model gfs --out output --cache-dir .cache/gfs \
  --terrain-catalog-ref output/terrain-catalog-ref.json --terrain-store-dir .cache/terrain
```

It prints the path of the manifest. `--cycle` picks a run, by default the newest.
The [map](../../docs/data.md#numeric-wind-map-data) needs `AV_NUMERIC_WIND=true`.
Without `--terrain-store-dir` the terrain comes from R2. Exit code 1 means a failed
or over-budget build, 2 a wrong command. [Development](../../docs/development.md#build-a-real-forecast)
walks through a local build, the [reference](../../docs/reference.md#batch-cli) lists
every command.

Weather arrives through one adapter per source format:
[indexed GRIB2](src/indexed-grib/README.md), [split GRIB2](src/split-grib/README.md)
and [WRF Zarr](src/wrf-zarr/README.md). Each reader keeps its own tries and deadline
and waits out a busy server's `Retry-After`, up to 60 s, through
[one rule](src/retriable.ts). The [terrain catalog](src/terrain/README.md) and the
[ridge tiles](src/ridge/README.md) are built on their own.

## Parallel builds

The hosted build freezes a plan, builds each group of frames as its own job, and
publishes once every receipt checks out.

```mermaid
flowchart LR
  terrain[Prepare or validate terrain] --> plan[Resolve cycle and frame groups]
  plan --> shards[Build frame groups]
  shards --> publish[Verify receipts and publish]
  shards --> xc[Write XC files]
  publish --> api[Verify live API]
```

The producer hash covers source bytes, comments included, so an edited comment
makes a new recipe. [Resuming a build](../../docs/operations.md#resume-a-build) needs
the recipe it started with.
