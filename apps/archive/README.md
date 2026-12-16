# `@av/archive`

Isolated historical forecast archival, verification join, and dataset preparation workspace. Archive sources stay outside the [producer hash groups](../batch/src/identity.ts). The shared lockfile contributes to `recipe.hash`.

## Modules

- [`storage.ts`](src/storage.ts) & [`r2-store.ts`](src/r2-store.ts): append-only `ArchiveWriteStore` (`If-None-Match: "*"`) and read-only `ArchiveReadStore` backed by local directories or Cloudflare R2 S3 (`@aws-sdk/client-s3`, bounded streaming reads and `p-retry`).
- [`ledger.ts`](src/ledger.ts): drains live `catalog/{model}/latest.json` activation history and `ledger/v1/{env}/{model}/confirmed/{epoch}-{seq}-{buildId}.json` receipts into immutable `segments/{epoch}-{firstSeq}-{lastSeq}.json` files, and resolves authoritative as-issued builds via `resolveAsOf`.
- [`roster.ts`](src/roster.ts) & [`launches.ts`](src/launches.ts): canonicalizes `1e5` coordinates, computes 64-bit coordinate IDs and Morton `spatialCellId`s, enforces rights clearance on station rosters, and decodes delta-encoded `pge`/`osm` launch catalogs with isolated source attribution.
- [`extract.ts`](src/extract.ts): generation-scoped point forecast and provenance extractor using flat TypedArrays, coalesced concurrent range reads, and bounded Zstd JSON parts.
- [`grids.ts`](src/grids.ts): standalone regional WRF (`wrf-zarr-v3`) full-grid archiver (planar byte-plane transposed Zstd shards, provenance, coverage, and prepared terrain) with clean-room `restoreGridSample`.
- [`profiles.ts`](src/profiles.ts): deduplicated native atmospheric profile and same-donor `DERIVED_LAYERS` scalar extractor plus `benchmarkProfileReads`.
- [`compact.ts`](src/compact.ts) & [`compact-checkpoint.ts`](src/compact-checkpoint.ts): O(N) Morton-sorted immutable Zstd compactor with sequential `If-None-Match: "*"` catalog pointers (`catalog/seq-{seq}.json`), late-arrival merging, and per-model UTC date checkpoints for bounded catch-up.
- [`matchup.ts`](src/matchup.ts) & [`splits.ts`](src/splits.ts): leakage-free as-issued station-forecast join, manifest-driven verification eligibility matrix, and union-find `0.25°` GFS footprint + embargoed temporal holdout split generator.
- [`cycle.ts`](src/cycle.ts) & [`cli.ts`](src/cli.ts): end-to-end `run-cycle` orchestrator and CLI entry point (`pnpm --filter @av/archive run archive -- --help`).

## Ledger replay

Each changed drain appends a [checkpoint](src/ledger-checkpoint.ts). Revisions sort newest first for a single-key lookup. Each epoch seeks past its last segment and probes open gaps. Missing receipts and recoverable builds stay active across epochs. The first drain replays all segments. New activations each own one segment so a delayed writer can fill a hole independently.

A committed archive wins over a missing live manifest. The [archive workflow](../../.github/workflows/forecast-archive.yml) serializes extraction and drains per environment. Keep manual extractions serialized too. Once both manifests are absent, loss is terminal for that immutable build ID.

The complete build report keeps snapshot CPU and bytes proportional to history. One confirmed hourly activation per revision with UTC + UUID build IDs costs about 0.94 GiB of retained Zstd snapshots in year one per model. Receipt-only and status-only changes add revisions. At that cadence the decoded size cap fits about 5.5 years. Larger histories replay the tail from the last checkpoint that fit.
