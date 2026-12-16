# Indexed GRIB2 input

Fetches `.idx` inventories and GRIB2 byte ranges, verifies source metadata, and
returns normalized isobaric frames for GFS and RRFS.

```sh
pnpm input:proof
pnpm test apps/batch/src/indexed-grib
```

## Configuration and pipeline

- [models.json](../../../../packages/contracts/config/models.json): selects
  source URLs, parameter identities, field roles, pressure routing, cycles, and
  windows.
- [source.ts](source.ts) & [provider.ts](provider.ts): validate product config
  and expose the shared provider interface.
- [acquire.ts](acquire.ts): manages session cancellation, bounded prefetch, and
  companion reuse.
- [transport.ts](transport.ts) & [admission.ts](admission.ts): verify inventory
  selections, cached bytes, and decoded GRIB metadata.
- [intervals.ts](intervals.ts): preserves `Float64` cumulative companions and
  verifies reset windows before trailing-window recovery.
- **Diagnostics & conversions**: optional `auxLevels` and `auxSurface`
  descriptors select instantaneous, two-surface (`surface` 4-tuple), or
  interval-maximum (`statistic: 2`) fields in
  [normalized units](../../../../packages/contracts/src/methods.ts). Wind
  components pair and rotate to Earth coordinates; `geometric-w-to-omega` uses
  hydrostatic density (dry density when humidity is missing).

Checked-in `fixtures/` retain upstream names and provenance. See
[science](../../../../docs/science.md#statistical-windows) for interval math.
