# Terrain inputs

Imports Copernicus GLO-90 surface heights (m above EGM2008) into an immutable catalog
in R2, and prepares them on the fine grid of each forecast.

```mermaid
flowchart LR
  source[Copernicus GLO-90] --> catalog[Immutable catalog]
  catalog --> prepared[Heights on a model's fine grid]
  prepared --> shards[Forecast shards]
```

## Import a dataset

Run the **Global terrain** workflow on `main`, or its steps by hand:

```sh
pnpm terrain inventory --out output/terrain-inventory.json
pnpm terrain sync --inventory output/terrain-inventory.json --out output/terrain-sync.json
pnpm terrain finalize --inventory output/terrain-inventory.json --out output/terrain-catalog-ref.json
```

`sync` repacks the source tiles with `uv` and reuses verified uploads when it runs
again. `CLOUDFLARE_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and
`R2_BUCKET` (or `TARGET_ENV=staging|production`) give access to R2. `--store-dir PATH`
uses a local folder instead.

Read a region back to check it. `--bounds` is `west,south,east,north`; a west greater
than east crosses the dateline.

```sh
pnpm terrain inspect --catalog-ref output/terrain-catalog-ref.json \
  --bounds 43.99,40.49,44.01,40.51 --out output/terrain-read.json
```

## Use in forecasts

The first forecast on a grid prepares its heights, and later ones reuse them until the
source, grid, coverage or method changes. Before you merge a coverage change, prepare
them from the branch:

```sh
pnpm terrain prepare-model --model icon-eu --catalog-ref output/terrain-catalog-ref.json \
  --source-cache-dir .cache/terrain-source/icon-eu --out output/terrain-icon-eu.json
```

A retry resumes from the last finished window.

[Operations](../../../../docs/operations.md#terrain-data) says which catalog forecasts
use, [development](../../../../docs/development.md#build-a-real-forecast) how to build
with a local one.
