# Split GRIB2 input

Reads ICON-EU, ICON, ICON-CH and HRDPS, whose providers publish a file per field or
variable, and returns model-level or pressure-level columns.

```sh
pnpm input:proof --model icon-eu    # reads every configured field at one cell
```

Each message has to match the configured parameter, level and time window before its
values count; a downloaded file that fails these checks is read once more, then fails
the build with its URL. Winds come back relative to true north, and rain as the rate
over the last interval of the run. Pinned-cycle admission waits up to 40 min once any
host answers, falls back to configured mirrors when the primary fails to connect, and
fails after 3 min when no host answers.

## ICON-EU and ICON (DWD)

Cells come from DWD's [triangular
mesh](../../../../docs/data.md#coverage-and-resolution), and one with no mesh cell in
reach fails the build. The plan job reads the mesh constants and level heights once a
cycle; shards take them from the plan artifact. ICON has no humidity at 2 m or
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
- Each file tries ECCC's mirror once before falling back to the primary host. If the
  primary has never connected and fails to connect, a usable mirror gets two more
  tries. A session drops a mirror that keeps failing. Receipts always name the
  primary URL.
