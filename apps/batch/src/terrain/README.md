# Terrain inputs

Imports Copernicus GLO-90 surface elevation tiles (metres relative to EGM2008)
into an immutable R2 catalog, reads bounded geographic windows, and prepares
reusable elevation arrays on target forecast grids.

## Import a dataset

Run [terrain.yml](../../../../.github/workflows/terrain.yml) on `main` for
`staging` or `production`, or run the CLI steps:

```sh
pnpm terrain inventory --out output/terrain-inventory.json
pnpm terrain sync --inventory output/terrain-inventory.json --out output/terrain-sync.json
pnpm terrain finalize --inventory output/terrain-inventory.json --out output/terrain-catalog-ref.json
```

Set `CLOUDFLARE_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and
`R2_BUCKET` (or `TARGET_ENV=staging|production`), or pass `--store-dir PATH` for
local storage. `sync` supports `--shard`, `--shards`, and `--concurrency` and
reuses verified upload receipts across retries. [repack.py](repack.py) repacks
source tiles into 512×512-tiled Cloud-Optimized GeoTIFFs via `uv`
([ingest.ts](ingest.ts)).

## Inspect a region

```sh
pnpm terrain inspect --catalog-ref output/terrain-catalog-ref.json \
  --bounds 43.99,40.49,44.01,40.51 --out output/terrain-read.json
```

`--bounds` takes `west,south,east,north` (`west > east` crosses the dateline).

## Use in forecasts

`forecast-terrain` prepares or validates packed DEM arrays in R2 from the pinned
catalog. Its cache hash binds source data, fine grid, coverage, and preparation
method (rekeying published arrays when only tile metadata changes).
[prepare.ts](../whole-domain/prepare.ts) stages cached values in sparse coverage
offset order. [reference.ts](reference.ts) caches the
[star rating](../../../../docs/science.md#base-quality-and-relief) ridge and floor
heights on the native grid. Outlook shards can load this reference alone.
Shards verify digests before weather acquisition. Local builds prepare missing
caches on first use.

Prepare a model locally and upload its arrays to R2 (run from a branch before
merging a coverage change):

```sh
pnpm terrain prepare-model --model icon-eu --catalog-ref output/terrain-catalog-ref.json \
  --source-cache-dir .cache/terrain-source/icon-eu --out output/terrain-icon-eu.json
```

Each completed window checkpoints to R2 so retries resume cleanly. See
[operations](../../../../docs/operations.md#terrain-data) for the hosted pin and
[development](../../../../docs/development.md#build-a-real-forecast) for local
`--terrain-catalog-ref` usage.

```mermaid
flowchart LR
  source[Native GLO-90] --> ingest[Verify and repack once]
  ingest --> catalog[Immutable global catalog and COGs]
  catalog --> reader[Bounded native reader]
  reader --> prepare[forecast-terrain: prepare requested grid]
  prepare --> artifact[Reusable R2 elevation and validity arrays]
  artifact --> plan[Forecast plan: validate and stage cached arrays]
  plan --> shards[Local load once per shard]
```

## Source layout

- [contract.ts](contract.ts): schemas, digests, and bounds validation.
- [source.ts](source.ts), [ingest.ts](ingest.ts), [repack.py](repack.py):
  upstream inventory, resumable R2 import, and COG repacking.
- [reader.ts](reader.ts): bounded COG range reads, seam stitching, and block
  cache.
- [sparse.ts](sparse.ts), [staging.ts](staging.ts): packed coverage-bound DEM
  preparation and local shard staging.
- [cli.ts](cli.ts) & [local-store.ts](local-store.ts): CLI entry point and
  filesystem storage backend.

## Tests

```sh
pnpm test apps/batch/src/terrain
uv run --python 3.12 --with rasterio==1.4.3 --with numpy==2.2.6 \
  python apps/batch/src/terrain/test_repack.py
```
