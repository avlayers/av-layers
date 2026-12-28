# `@av/archive`

Isolated historical forecast archival, verification join, and dataset
preparation workspace. Archive sources stay outside the
[producer hash groups](../batch/src/identity.ts); the shared lockfile still
contributes to `recipe.hash`.

```sh
pnpm --filter @av/archive run archive -- --help
pnpm test apps/archive
```

## Flow

[`cli.ts`](src/cli.ts) runs [`cycle.ts`](src/cycle.ts) (`run-cycle`): drain the
activation history into an append-only ledger and archive covered points
and regional WRF grids. Native profiles require `--extract-profiles true`.
[Scheduled compaction](../../docs/operations.md#forecast-archive) writes
Morton-sorted Zstd parts with per-model date checkpoints.
[`storage.ts`](src/storage.ts) owns the append-only write and read-only stores;
[`matchup.ts`](src/matchup.ts) and [`splits.ts`](src/splits.ts) build the
as-issued station join and holdout splits.

[`launch-file.ts`](src/launch-file.ts) and [`xc-file.ts`](src/xc-file.ts) build
the served [launch](../../docs/operations.md#launch-file) and
[XC](../../docs/operations.md#xc-file) files. The Forecast series workflow writes
them to the live bucket.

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
