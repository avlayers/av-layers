# WRF Zarr input

Reads committed `av-wrf` Zarr v3 stores into sparse model-level forecast frames.
[models.json](../../../../packages/contracts/config/models.json) maps each
public model ID to its upstream source ID, grid, coverage, and forecast window.

```sh
pnpm input:proof --model av-wrf --cycle 2026-11-13T00:00:00Z --source-store-dir ../av-wrf/output/forecast-20261113/store
pnpm test apps/batch/src/wrf-zarr
```

## Modules and contract

- [wrf-zarr-v3.schema.json](../../../../packages/contracts/schemas/wrf-zarr-v3.schema.json):
  owns field names, units, and codecs.
- [ready.ts](ready.ts): validates the cycle, parent model, optional forcing
  cycle, grid, windows and object inventory. Plans pin the receipt. Serial
  and parallel builds preserve the parent run when supplied.
- [metadata.ts](metadata.ts): validates array layout and coordinates.
- [shard.ts](shard.ts) & [codec.ts](codec.ts): reads Zarr shards via
  [Zarrita](https://github.com/manzt/zarrita.js) with bounded native Zstd,
  checks producer ranges, copies active cells one spatial chunk at a time, and
  verifies index CRC32C with the AWS SDK.
- [provider.ts](provider.ts): preserves Earth-relative winds, `Pa/s` omega, and
  instantaneous values; averages source fluxes and precipitation rates over each
  hourly output interval (any missing contributor marks the interval missing).

## Local and hosted runs

Omit `--source-store-dir` to read private R2. An explicit `--cycle` selects its
receipt directly (including cycles withheld from `latest.json`); omitting it
reads `latest.json`. See [local development](../../../../docs/development.md#wrf-zarr).

Manual staging dispatch with the receipt's `publish_origin_utc`:

```sh
gh workflow run forecast.yml --ref main -f model=av-wrf \
  -f cycle=2026-11-13T00:00:00Z -f environment=staging
```

Automated runs arrive via the
[GitHub dispatch envelope](../../../../docs/extensions.md#publish-an-external-cycle)
from `av-wrf`.
