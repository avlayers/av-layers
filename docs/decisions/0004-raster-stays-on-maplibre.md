# 0004. The lift and rain raster stays on MapLibre sources

**Status:** superseded, 2026-12-21

The [final raster pack](https://github.com/avlayers/av-layers/issues/478)
expired at 07:00 UTC. Production and staging had no retained raster builds.
Retire the palette overlay, its tile routes and PMTiles reader together.
[Lift delivery](../operations.md#lift-map-delivery) now uses the same
numeric fields on the GPU and CPU.

## Context

The lift and rain rasters run through a home-grown pipeline: the
`features/raster/` overlay and overview, the palette remap worker
(`tile-remap*`), the raster budget and crop, and `@av/client`'s raster tile
transport with its request scheduler and preparation budget. deck.gl's
`TileLayer` offers caching, request throttling and parent-tile fallback, and
the plan proposed moving the raster onto it, ideally drawing value-encoded tiles
so one shader colours them per theme.

The owner chose one pull request with no new published files. Without value
tiles a deck.gl layer would still need the palette lookup on the GPU, and it
would have to reproduce what the current pipeline is tuned for:

- frame slots staged ahead of playback, so scrubbing shows no blank frames;
- one memory budget shared by raster and wind, with foreground requests
  admitted before background prefetch;
- overview tiles that cover the view while fine tiles load and swap in without
  a flash;
- overlay readiness that the timeline and notices read to say when a frame is
  shown, loading or unavailable.

## Decision

Keep the raster on MapLibre sources and split the pipeline by concern instead:
each file owns one of slots, overview, remap, budget and the tile transport.
The tile transport's retries move to `p-retry` (ADR 0002).

## Consequences

- No new published artifact and no change to the public palette tile route.
- The palette lookup (`paletteValueLut`) and the remap worker stay.
- `pnpm visual-check` and the raster tests guard the split, since the pixels
  must not change.

## Revisit when

The batch publishes value-encoded tiles, or deck.gl's tile layer can share a
memory budget with wind and report per-frame readiness. Then the overlay,
overview, remap worker and raster budget can go in one change.

## Revisited, 2026-11-29

[PR #172](https://github.com/avlayers/av-layers/pull/172) publishes value data
for lift: map-data v4 fine cells carry stored MSL and AGL lift, and a lift
pyramid (`lift-{stride}`) covers lower zooms. Lift now renders from those
numeric mosaics on a deck.gl layer in the MapLibre context
([lift-map-layer.ts](../../apps/preview/src/features/lift-map/lift-map-layer.ts)),
coloured per theme by one shader, and shares the preparation budget and
request scheduler with wind. Rain stays on palette rasters through
`RasterOverlay`, which also draws lift for builds without readable map-data.
Builds keep publishing the lift raster tiles, v4 included: the preview offers a
lift layer only when the build has its raster template.

## Revisited, 2026-12-15

Lift layers (`usable-lift-msl`, `usable-lift-agl`) are now `delivery: 'samples-only'`
and no model emits lift `.pmtiles` archives; rain renders from numeric
`precip-rate` `map-data` fields (`rain-field-source.ts`). `RasterOverlay` stays
only as the compatibility reader until every retained pre-retirement raster
build and offline pack expires (`pnpm release:matrix`, #478).
