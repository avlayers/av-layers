# Indexed GRIB2 input

Reads GFS and RRFS. It finds each field in the inventory beside a file, fetches only
that byte range, and returns pressure-level columns.

```sh
pnpm input:proof    # reads every configured field at one cell
```

Each message has to match the configured parameter, level and time window before its
values count. Winds come back relative to true north.

Fluxes and rain that accumulate over several hours are read with their earlier
companion, which leaves the last interval. [Science](../../../../docs/science.md#statistical-windows)
has the math.

Fixtures keep their upstream names and provenance.
