# WRF Zarr input

Reads the Zarr stores that `av-wrf` commits, and returns model-level columns.

```sh
pnpm input:proof --model av-wrf --cycle 2026-11-13T00:00:00Z --source-store-dir ../av-wrf/output/forecast-20261113/store
```

Without `--source-store-dir` it reads the private R2 bucket. A named `--cycle` reads
that run's receipt, even one withheld from the latest pointer; without it the newest
run counts.

The [store schema](../../../../packages/contracts/schemas/wrf-zarr-v3.schema.json) sets
field names, units and codecs. The receipt of a run lists every object with its
checksum and names the parent run. Winds are already relative to true north. Fluxes and
rain are averaged over each output interval, and a missing part leaves the interval
missing.

`av-wrf` [announces its runs](../../../../docs/extensions.md#publish-an-external-cycle)
to the hosted build. To stage one by hand, give the `publish_origin_utc` of its
receipt:

```sh
gh workflow run forecast.yml --ref main -f model=av-wrf \
  -f cycle=2026-11-13T00:00:00Z -f environment=staging
```
