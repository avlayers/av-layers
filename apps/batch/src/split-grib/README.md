# Split GRIB2 input

Reads ICON-EU, ICON, ICON-CH and HRDPS, whose providers publish a file per field or
variable, and returns model-level or pressure-level columns.

```sh
pnpm input:proof --model icon-eu    # reads every configured field at one cell
```

Without `--cycle` the newest complete run counts. A named one waits up to 40 min for
late files.

Each message has to match the configured parameter, level and time window before its
values count. Winds come back relative to true north, and rain as the rate over the
last interval of the run.

## ICON-EU and ICON (DWD)

The files hold DWD's triangular mesh. Each output cell takes the nearest mesh cell,
and a cell with none in reach fails the build. ICON has no humidity at 2 m or
boundary-layer depth, so both are [derived](../../../../docs/science.md#input-fields).

## ICON-CH (MeteoSwiss)

The mesh and mapping are those of ICON. The delivery differs:

- A search of MeteoSwiss's [STAC catalogue](https://data.geo.admin.ch/api/stac/v1)
  finds the files, and signed URLs read them. Receipts and cache keys use the
  stable path.
- One file holds every level. Only the needed ones are read.
- Constants get a new time stamp every cycle, so they match by grid.
- Only the control member of the ensemble is read.

## HRDPS (ECCC)

- Winds follow the rotated grid until they are turned to true north.
- The shards of a build share one terrain analysis.
- Each file gets one try at ECCC's mirror, then retries at the primary host. A
  session drops a mirror that keeps failing. Receipts always name the primary URL.
