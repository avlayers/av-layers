# Split GRIB2 input

Fetches configured single-field GRIB2 objects and normalizes model-level or
isobaric columns.

```sh
pnpm input:proof
pnpm test apps/batch/src/split-grib
```

[models.json](../../../../packages/contracts/config/models.json) owns URLs,
parameter identities, field roles, flux signs, selected levels and cycles.
[source.ts](source.ts) validates each instance and derives half-level interfaces
or isobaric level lists.
[acquire.ts](acquire.ts) owns static geometry, companion reuse and cancellation;
[fields.ts](fields.ts) checks source parameters, levels and statistical windows.
Optional `auxSurface` and `auxLevels` descriptors select instantaneous diagnostics;
their [normalized fields](../../../../packages/forecast/src/inputs.ts) retain
per-cell missingness and sentinel masking. Layer descriptors bind both fixed
surfaces. Configured precipitation accumulations use same-run companions to
recover trailing rates with the shared interval kernel and GRIB packing
tolerances.

ICON-EU and ICON (global R03B07, bounded to New Zealand by its output grid) read
DWD's native triangular mesh through the v1 URLs in the source configuration ([announcement](https://www.dwd.de/DE/leistungen/opendata/neuigkeiten/opendata_september2026_1.html)).
[grib.ts](grib.ts) accepts uncompressed grid template 3.101 objects that match
the configured `nativeGrid` number, UUID and point count, and decodes simple or
CCSDS packing; [codec/ccsds.ts](codec/ccsds.ts) is a bounded pure-TypeScript
decoder. Reference tests cover libaec and ecCodes data.

HRDPS reads ECCC MSC Datamart split GRIB2 objects on the Continental 2.5 km
rotated lat-lon grid (template 3.1) with JPEG 2000 (DRT 5.40) decoding and rotates grid-relative winds to Earth-relative east/north components. Sets of up to
`MAX_REGION_DECODE_POINTS` (4096) cells use region decode, which entropy-decodes only the touched
codeblocks; larger sets decode the whole image with OpenJPEG's WASM build and gather, because region
decode of a shard's millions of cells is about 200x slower.
Object reads try the configured `mirrorUrlTemplates` first (ECCC's HPFX
server, same path as Datamart). Each object gets one mirror try, decode
included; any failure reads it from `urlTemplate`, which keeps its own retries; a try ends when it stops receiving bytes or passes a cap,
and all tries of one object share a deadline ([limits](acquire.ts)). A try that cannot connect waits 30 s
and does not count against the tries, so a runner that loses its route to the host keeps asking until the deadline. A retry continues a
partial object where the server allows it. A session stops using a mirror once it has failed three
objects and more than a fifth of its tries. Receipts and the cache key keep the
primary URL, and run discovery probes only the primary.
`fetchConcurrency` sets object reads in flight per frame; JPEG 2000 decodes
stay capped by the decoder pool. Shard logs report
`downloadMs`, `decodeMs`, bytes, retries (connect waits included), `resumes`, `connectWaits` and mirror counts beside `phasesMs`.

[native-grid.ts](native-grid.ts) maps active output cells to the nearest native
cell on the sphere within `nativeGrid.maxMappingDistanceM`. A session reads `CLAT` and `CLON` once, validates the configured
mesh identity, then reuses one donor per output column across terrain, half-level
heights, weather and statistical companions. Unmapped cells fail acquisition.
Frame receipts retain coordinate object hashes, mesh identity and the donor-map
hash. [Capacity admission](../whole-domain/capacity.ts) includes the retained map.

The regular output grid, coverage and terrain subdivision remain configured in
`models.json`. Nearest-cell columns preserve native values; they differ from
DWD's former field-specific regular-grid interpolation
([DWD interpolation guide](https://www.dwd.de/DE/leistungen/opendata/help/modelle/Opendata_cdo_EN.pdf?__blob=publicationFile&v=3)).
Native U/V are Earth-relative east/north components.

ICON sets `fields.specificHumidity2m.conversion: dewpoint-to-specific-humidity` to
convert `TD_2M` with surface pressure, and `derivedSurface.pblHeightM: bulk-richardson`
to compute boundary-layer depth from the model-level columns.

See [science](../../../../docs/science.md#input-fields) for midpoint heights and
flux recovery, and [third-party notices](../../../../THIRD_PARTY_NOTICES.txt).
