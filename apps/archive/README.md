# `@av/archive`

Isolated historical forecast archival, verification join, and dataset preparation workspace. Source files under `apps/archive/src/` stay outside `apps/batch/src/identity.ts` producer inputs so `recipe.hash` and `scienceHash` remain invariant.

## Modules

- [`storage.ts`](src/storage.ts) & [`r2-store.ts`](src/r2-store.ts): append-only `ArchiveWriteStore` (`If-None-Match: "*"`) and read-only `ArchiveReadStore` backed by local directories or Cloudflare R2 S3 (AWS SigV4 with transient backoff retries and bounded streaming reads).
- [`ledger.ts`](src/ledger.ts): drains live `catalog/{model}/latest.json` activation history and `ledger/v1/{env}/{model}/confirmed/{epoch}-{seq}-{buildId}.json` receipts into immutable `segments/{epoch}-{firstSeq}-{lastSeq}.json` files, and resolves authoritative as-issued builds via `resolveAsOf`.
- [`roster.ts`](src/roster.ts) & [`launches.ts`](src/launches.ts): canonicalizes `1e5` coordinates, computes 64-bit coordinate IDs and Morton `spatialCellId`s, enforces rights clearance on station rosters, and decodes delta-encoded `pge`/`osm` launch catalogs with isolated source attribution.
- [`extract.ts`](src/extract.ts): generation-scoped point forecast and provenance extractor using flat TypedArrays, coalesced concurrent range reads, and bounded Zstd JSON parts.
- [`grids.ts`](src/grids.ts): standalone regional WRF (`wrf-zarr-v3`) full-grid archiver (planar byte-plane transposed Zstd shards, provenance, coverage, and prepared terrain) with clean-room `restoreGridSample`.
- [`profiles.ts`](src/profiles.ts): deduplicated native atmospheric profile and same-donor `DERIVED_LAYERS` scalar extractor plus `benchmarkProfileReads`.
- [`compact.ts`](src/compact.ts): O(N) Morton-sorted immutable Zstd compactor with sequential `If-None-Match: "*"` catalog pointers (`catalog/seq-{seq}.json`) and late-arrival merging.
- [`matchup.ts`](src/matchup.ts) & [`splits.ts`](src/splits.ts): leakage-free as-issued station-forecast join, manifest-driven verification eligibility matrix, and union-find `0.25°` GFS footprint + embargoed temporal holdout split generator.
- [`cycle.ts`](src/cycle.ts) & [`cli.ts`](src/cli.ts): end-to-end `run-cycle` orchestrator and CLI entry point (`pnpm --filter @av/archive run archive -- --help`).
