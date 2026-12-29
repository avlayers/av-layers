# Ridge response tiles

The terrain half of the Ridge Field: how fast air rises over each slope per 1 m/s of
wind at 50 m above the ground. Tiles are built once from pinned Mapterhorn terrain, and
the client multiplies them by the wind of the hour.
[Ridge lift research](../../../../docs/research/ridge-lift.md) has the method, the
validation and the decisions.

```sh
uv run --python 3.12 --with numpy==2.2.6 --with scipy==1.18.1 --with pillow==13.0.0 --with pmtiles==3.4.1 \
  python apps/batch/src/ridge/ridge.py tile --lat 38.75 --lon -78.6 --out massanutten.ridge
```

After a format change, `python test_ridge.py --write-golden` renews the golden tile that
the client's decoder test reads. After a change of the terrain pin, rerun
`python report.py --out DIR`.

## File format

A tile (`AVRG`, format 2) is a 64-byte little-endian header (`ridge.HEADER`), then one
deflate-raw stream of four planes in order, each row-major at its own size: E50 and N50
at 512², relief at 128² and RIX at 32². A coarser plane's pixel is the block mean of the
full-resolution pixels it covers.

Each byte is an int8 code minus the prediction left + up − upper-left, wrapping mod 256,
where outside the plane reads 0. `ridge._unpredict` inverts it. A `w/U` code is
`round(w/U ÷ 0.01)`. Relief is the uint8 code of `ridge.decode_relief`: 2 m steps to 254 m,
then 16 m. RIX is the uint8 `round(share × 255)` of ground within 3,500 m steeper than 0.3.
A wind blowing *toward* (u, v) gives `w = u·E + v·N`.

**Manifest** (`manifest.bin`): a 32-byte header (`build.MANIFEST`: `AVRM`, format 1,
method, pin, zoom, side 1024, built and stored counts), then one deflate-raw stream of two
1024² bitmaps, built then stored, row-major with tile (x, y) at bit `x & 7` of byte
`(y·1024 + x) >> 3`. Built but not stored is flat or sea; not built reads not modelled.

## Global build

The **Ridge tiles** workflow lists the tiles with land, builds them in shards, and
uploads the manifest last. Islands under about 1 km can be missed.
[ADR 0009](../../../../docs/decisions/0009-ridge-tiles-are-r2-objects.md) covers storage
and serving.

## Close-up response

Format 3 adds four z11 tiles to each stored z10 tile, for the view close up. It stores only
the two 512² wind responses; the client keeps the parent's relief and RIX. Both z11 bitmaps
have side 2048: built marks attempts, stored the tiles that exist. Where terrain is missing
or excluded, as around Japan, the view stays at z10.

To release it:

1. Deploy the production API. Run the workflow from `main` with `ridge-v3`,
   `production`, `fixtures`. Compare the unpinned manifest and sample tiles with the
   production parent.
2. Check coverage, the slowest shard, memory, reads, CPU, uploaded bytes and storage for
   retained releases against the approved budget, R2 writes, verification reads and runner
   egress included. Then pass the fixture id as `approved_fixture` with `production`,
   `global`.
3. Check the manifest digest, the stored mask and sample tiles through the production
   API before you pin the release. To roll back, revert the pin. A failed upload leaves
   an unreferenced prefix; start a fresh run.
