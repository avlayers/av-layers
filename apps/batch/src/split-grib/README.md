# Split GRIB2 input

Fetches single-field GRIB2 objects and normalizes model-level or isobaric
columns for ICON-EU, ICON, MeteoSwiss ICON-CH, and HRDPS.

```sh
pnpm input:proof --model icon-eu
pnpm test apps/batch/src/split-grib
```

## Configuration and pipeline

- [models.json](../../../../packages/contracts/config/models.json) owns URLs,
  parameter identities, field roles, flux signs, selected levels, and cycles.
- [source.ts](source.ts): validates each product and derives half-level
  interfaces or isobaric level lists.
- [acquire.ts](acquire.ts): owns static geometry, companion reuse, and
  cancellation; [fields.ts](fields.ts) verifies parameters, levels, and
  statistical windows.
- Optional `auxSurface` and `auxLevels` descriptors select instantaneous
  diagnostics in [normalized fields](../../../../packages/forecast/src/inputs.ts)
  with per-cell missingness and sentinel masking. Precipitation accumulations
  recover trailing rates from same-run companions using GRIB packing tolerances.

## ICON-EU and ICON (DWD triangular mesh)

- Reads DWD's native triangular mesh via v1 URLs
  ([announcement](https://www.dwd.de/DE/leistungen/opendata/neuigkeiten/opendata_september2026_1.html)).
- [grib.ts](grib.ts) validates uncompressed grid template 3.101 objects
  (`nativeGrid` number, UUID, point count) and decodes simple or CCSDS packing
  via [codec/ccsds.ts](codec/ccsds.ts) (pure TypeScript, verified against libaec
  and ecCodes vectors).
- [native-grid.ts](native-grid.ts) reads `CLAT` and `CLON` once per session and
  maps active output cells to the nearest native cell within
  `nativeGrid.maxMappingDistanceM`. Unmapped cells fail acquisition; receipts
  record coordinate hashes, `nativeGrid` UUID/point count, and the donor-map
  hash (counted in [capacity admission](../whole-domain/capacity.ts)).
- Native U/V are Earth-relative. ICON and ICON-CH convert `TD_2M` to 2 m specific
  humidity (`dewpoint-to-specific-humidity`) and derive `pblHeightM` via bulk
  Richardson number.

## MeteoSwiss ICON-CH (STAC)

ICON-CH uses the same mesh decoding and nearest-cell mapping as ICON.

- `upstream.stac` replaces `urlTemplate`: [stac.ts](stac.ts) finds each
  object by a per-variable [STAC](https://data.geo.admin.ch/api/stac/v1)
  search (every step of a cycle in one or two pages) or a collection asset, and
  reads it through the pre-signed URL. Receipts, cache keys and errors use the
  stable object path; a resolved URL must point at it.
- Multi-level objects hold every level as equal-length messages, top level
  first. A session reads each object once ([stac-stage.ts](stac-stage.ts)): a
  16-byte header, then only the selected levels as contiguous ranges, four at a
  time, cached per message as `<object>#L<level>`. A frame starts all its
  objects at once, two in flight.
  Constants files (`CLAT`, `CLON`, `HSURF`, `HHL`) are read whole and split;
  MeteoSwiss re-stamps them every cycle, so they match on the native grid UUID
  instead of the reference time. Forecast planning stages them for the shards
  (`cacheStatics`).
- [grib.ts](grib.ts) reads ensemble templates 4.1 and 4.11 (generating process
  4) for the control member only, and gathers 16-bit simple packing straight
  from the payload.
- A cycle is complete once every needed field step is listed. Discovery falls
  back to an earlier cycle; admission of an explicit cycle waits up to 40 min.

## HRDPS (ECCC MSC Datamart)

- Reads Continental 2.5 km rotated lat-lon objects (template 3.1) with JPEG 2000
  (DRT 5.40) decoding and rotates grid-relative winds to Earth-relative
  east/north.
- [Forecast planning](../../../../scripts/publication-workflow.ts) shares one
  compressed `HGT_Sfc` analysis per cycle. Each shard decodes its own cells and
  records the source digest.
- [grib.ts](grib.ts) selects region decode for small point sets and full-image
  OpenJPEG WASM decode for larger sets.
- **Mirror & retries** ([acquire.ts](acquire.ts)): each object tries
  `mirrorUrlTemplates` (ECCC HPFX) once, decode included, before falling back to
  `urlTemplate` with retries and byte-range resume under one per-object
  deadline. Connect failures wait 30 s outside the retry count; a session that
  has never connected to the primary host fails fast after 60 s instead of
  waiting the 12 min object deadline. A session drops
  a mirror after at least 3 failures at a failure rate of 20% or more. Cache keys, receipts,
  and run discovery use the primary URL.
- `fetchConcurrency` caps in-flight reads per frame; JPEG 2000 decodes share the
  decoder pool. Shard logs emit `downloadMs`, `decodeMs`, bytes, retries,
  `resumes`, `connectWaits`, mirror counts, and `stacSearchMs` (summed waits on
  STAC lookups, four at a time per session) beside `phasesMs`.

See [science](../../../../docs/science.md#input-fields) for midpoint heights and
flux recovery, and [third-party notices](../../../../THIRD_PARTY_NOTICES.txt).
