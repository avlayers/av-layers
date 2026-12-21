# 0009. Store each Ridge response tile as one R2 object

**Status:** accepted, 2026-12-18

## Context

The ridge lift Field multiplies a static terrain response by the forecast wind
([research](../research/ridge-lift.md)). The response is built once per
Mapterhorn release by [build.py](../../apps/batch/src/ridge/build.py) in
format 2 ([README](../../apps/batch/src/ridge/README.md)): about 181k land z10
tiles, 23 GB. The Perdigão block (Portugal, 256 tiles) stored 158 tiles,
26.4 MB (largest 284 KB), in 267 s on one process; 98 were flat.

The API's PMTiles reader is WebP-only and serves legacy raster builds, so a
binary archive would need a second reader.

## Decision

- [ridge.yml](../../.github/workflows/ridge.yml) builds 16 shards of z6 blocks
  against one pinned Mapterhorn ETag and writes each tile to
  `terrain/ridge/<build>/10/<x>/<y>.ridge`, build id
  `ridge-v2-<pin8>-<YYYYMMDDTHHMMZ>`. `manifest.bin` (built and stored z10
  bitmaps) is written once, last, after every block is accounted for. Tile
  uploads refuse a build that already has a manifest.
- [ridge.ts](../../apps/api/src/ridge.ts) serves the manifest and tiles as plain
  R2 GETs, cached as immutable for a day; the build id in the path is the
  cache key.
- The [preview](../../apps/preview/src/features/ridge/ridge-release.ts) pins
  the z10 build and adds a z11 detail build on the production API.

## Close-up response

[Format 3](../../apps/batch/src/ridge/README.md#close-up-response) keeps the same
object and cache policy under a separate build id and zoom. Keep both releases
through rollback. The z10 release supplies the safety inputs for both scales.

## Consequences

- A global z10 build is about 181k PUTs (about $0.80 once) and $0.35/month of
  storage. A Mapterhorn republish mid-run fails the shards; rerun from a new
  inventory. A failed shard reruns alone: tiles overwrite until the manifest,
  which is write-once.
- A new terrain release is a new build id. Old builds stay until deleted by
  hand, after the pin moves.
- The client fetches the manifest once and asks only for stored tiles, so flat
  and sea tiles cost no request.

## Revisit when

- Offline packs carry Ridge ([#1008](https://github.com/avlayers/av-layers/issues/1008)):
  a per-region archive may beat per-tile objects there.
- A second binary terrain product needs serving: one archive reader may then
  pay for itself.
