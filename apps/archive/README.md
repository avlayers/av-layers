# `@av/archive`

Isolated historical forecast archival, verification join, and dataset
preparation workspace. Archive sources stay outside the
[producer hash groups](../batch/src/identity.ts); the shared lockfile still
contributes to `recipe.hash`.

```sh
pnpm --filter @av/archive run archive -- --help
pnpm test apps/archive
```

## Source layout

- [`storage.ts`](src/storage.ts) & [`r2-store.ts`](src/r2-store.ts):
  append-only `ArchiveWriteStore` (`If-None-Match: "*"`) and read-only
  `ArchiveReadStore` for local directories or R2 (`@aws-sdk/client-s3`, bounded
  streaming reads, `p-retry`).
- [`ledger.ts`](src/ledger.ts) & [`ledger-checkpoint.ts`](src/ledger-checkpoint.ts):
  drains `catalog/{model}/latest.json` and confirmation receipts into immutable
  `segments/{epoch}-{firstSeq}-{lastSeq}.json` files, writes checkpoints, and
  resolves as-issued builds via `resolveAsOf`.
- [`roster.ts`](src/roster.ts) & [`launches.ts`](src/launches.ts): canonicalizes
  `1e5` coordinates, computes 64-bit coordinate IDs and Morton `spatialCellId`s,
  enforces station rights clearance, and decodes `pge`/`osm` launch catalogs.
- [`extract.ts`](src/extract.ts): extracts covered point forecasts and
  provenance into bounded Zstd JSON parts using coalesced range reads.
- [`grids.ts`](src/grids.ts): archives regional WRF (`wrf-zarr-v3`) full grids
  as planar byte-transposed Zstd shards with `restoreGridSample`.
- [`profiles.ts`](src/profiles.ts): extracts deduplicated native atmospheric
  profiles and same-donor `DERIVED_LAYERS` scalars.
- [`compact.ts`](src/compact.ts) & [`compact-checkpoint.ts`](src/compact-checkpoint.ts):
  Morton-sorted immutable Zstd compactor with sequential `catalog/seq-{seq}.json`
  pointers, late-arrival merging, and per-model UTC date checkpoints for bounded
  catch-up.
- [`matchup.ts`](src/matchup.ts) & [`splits.ts`](src/splits.ts): as-issued
  station-forecast join, verification eligibility matrix, and spatial/temporal
  holdout split generator.
- [`cycle.ts`](src/cycle.ts) & [`cli.ts`](src/cli.ts): `run-cycle` orchestrator
  and CLI entry point.

## Ledger replay

- Each changed drain writes a [checkpoint](src/ledger-checkpoint.ts) sorted
  newest first for single-key lookup. Each epoch seeks past its last segment and
  probes open gaps so delayed writers can fill holes independently.
- The [archive workflow](../../.github/workflows/forecast-archive.yml)
  serializes drains and extraction per environment; keep manual runs serialized.
- A committed archive survives a missing live manifest; if both manifests are
  absent, that build ID is unrecoverable.
- At one confirmed hourly activation per revision, retained Zstd snapshots cost
  ~0.94 GiB/year per model and fit ~5.5 years under the decoded size cap; longer
  histories replay the tail from the last fitting checkpoint.
