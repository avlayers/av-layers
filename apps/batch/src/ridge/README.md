# Ridge response tiles

Builds the terrain half of the ridge lift Field: rising air per 1 m/s of wind at 50 m above the ground,
one file per z10 tile plus optional z11 responses, from Mapterhorn terrain pinned by its `planet.pmtiles` ETag. The client multiplies by the
hour's wind; nothing here depends on weather. Method, bars and decisions:
[ridge lift research](../../../../docs/research/ridge-lift.md).

```sh
uv run --python 3.12 --with numpy==2.2.6 --with scipy==1.18.1 --with pillow==13.0.0 --with pmtiles==3.4.1 \
  python apps/batch/src/ridge/ridge.py tile --lat 38.75 --lon -78.6 --out massanutten.ridge
```

- [ridge.py](ridge.py): window read, response, relief, the file format (`AVRG` format 2, `ridge-v2`).
- [report.py](report.py): fixtures, real-terrain seam checks, encoding comparison, and the stratified global estimate.
  Rerun it whenever the terrain pin changes.
- [test_ridge.py](test_ridge.py): synthetic checks and the [golden tile](golden.ridge) the client's decoder test
  reads. `python test_ridge.py --write-golden` regenerates it when the format number changes.

## File format

A 64-byte little-endian header (`ridge.HEADER`), then one deflate-raw stream (`DecompressionStream('deflate-raw')`
in a worker). The stream holds four planes in order, each row-major at its own size: E50 and N50 at 512², relief at
128² and RIX at 32². A coarser plane's pixel is the block mean of the full-resolution pixels it covers. Each byte is an int8 code minus the prediction left + up − upper-left (wrapping mod 256; outside the plane
reads 0), inverted by `ridge._unpredict`. A `w/U` code is `round(w/U ÷ 0.01)`; relief is the uint8 code of
`ridge.decode_relief` (2 m steps to 254 m, then 16 m); RIX is the uint8 `round(share × 255)` of ground within
3,500 m steeper than 0.3 (both in the header). A wind blowing *toward* (u, v) gives `w = u·E + v·N`.
[golden.json](golden.json) gives samples at each plane's own (row, col).

## Global build

[ridge.yml](../../../../.github/workflows/ridge.yml) runs [build.py](build.py) `inventory` (land z6 blocks from the
z5 overview, so islands under about 1 km can be missed), 16 `build` shards, then `manifest`; each shard's tiles go up
with `pnpm ridge upload` ([cli.ts](cli.ts)) and the manifest goes up last. Storage and serving:
[ADR 0009](../../../../docs/decisions/0009-ridge-tiles-are-r2-objects.md).

**Manifest** (`manifest.bin`): a 32-byte header (`build.MANIFEST`: `AVRM`, format 1, method, pin, zoom, side 1024,
built and stored counts), then one deflate-raw stream of two 1024² bitmaps, built then stored, row-major with tile
(x, y) at bit `x & 7` of byte `(y·1024 + x) >> 3`. Built but not stored is flat or sea; not built reads not modelled.

## Close-up response

[detail.py](detail.py) computes four z11 tiles per stored z10 parent from one
padded window. Format 3 stores only the two 512² wind responses. Each child
keeps the parent’s relief and RIX on the client. Missing or excluded terrain
leaves the view at z10; tiles around Japan are excluded.
[detail_build.py](detail_build.py) splits a global build into 48 shards, pins
the parent manifest and archive, checks each shard against its upload receipt, then seals
the inventory. Both z11 bitmaps have side 2048. Built records attempts,
stored records available children. [detail.ridge](detail.ridge) exercises
the format across languages.

1. Deploy the production API. Run the Ridge tiles workflow
   from main with `ridge-v3`, `production`, `fixtures`. Check the unpinned manifest
   and sample tile reads alongside the production parent.
2. Check coverage, slowest shard, RSS, range reads, CPU, uploaded bytes and
   storage for retained releases against the approved budget. Compare the
   coordinator plus one peak polar window per worker with runner memory.
   Include R2 writes, verification reads and runner egress. Pass the fixture
   id as `approved_fixture` with `production`, `global`.
3. Check the production manifest digest, stored mask and sample tiles through
   the API before pinning the release. Revert the preview pin to roll back.
   A failed upload leaves an unreferenced prefix. Start a fresh run.

## Physics check (Perdigão)

`validate_perdigao.py` scores the response against the 2017 Perdigão DLR coplanar lidar, driven by the upwind crest
tower. It needs EOL datasets 536.011 (ISFS 5-minute) and 536.085 (coplanar lidar), one folder each:

    uv run --with numpy==2.2.6 --with scipy==1.18.1 --with pillow==13.0.0 --with pmtiles==3.4.1 --with netcdf4 \
      python validate_perdigao.py --isfs ISFS_DIR --lidar LIDAR_DIR --out report.json

Results and how to read them: docs/research/ridge-lift.md, "Physics validation results".
