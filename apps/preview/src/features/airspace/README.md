# Airspace

openAIP airspace (CC BY-NC 4.0) cut into vector tiles for the map, point card,
launch forecast, Windgram, XC profile and 3D view. The API reads the same tiles
for [route suggestions](../../../../../packages/xc/src/airspace.ts).

```sh
pnpm airspace:fetch output/airspace/raw    # per-country exports; with OPENAIP_API_KEY, verified against API
pnpm airspace:build output/airspace/raw output/airspace/next [previous build dir] [--accept-shrink]
```

## Build and format

- [airspace-format.ts](airspace-format.ts): owns inclusion rules
  (`airspaceKind`), published limits (`airspaceLimit`, `limitText`),
  conservative floor (`floorLowM`), short names (`shortName`), and tile
  properties (`AreaProps`, `LabelProps`) at `TILE_ZOOM` and `TILE_EXTENT`.
- [scripts/airspace.ts](../../../../../scripts/airspace.ts) writes the release,
  tile inventory and diff. Given a previous build, `shrinkGuard` checks missing
  country exports, global losses and losses in countries meeting its size threshold.
- Area tile v2 stores OpenAIP type for TMZ and RMZ in `e` so point cards list
  equipment requirements beside flight limits and charts draw dashed bounds; v1
  radio zones stay generic.

## Runtime

- [airspace-channel.ts](airspace-channel.ts) lazy-loads
  [airspace-layer.ts](airspace-layer.ts) when `Layers → Airspace` (`Z`) is enabled.
  Tiles load from `/airspace/<AIRSPACE_TAG>/7/<x>/<y>.pbf` via the `av-airspace`
  protocol. A tile outside `tiles.json` is empty. A failed read of a listed
  tile or the index leaves coverage unknown.
- Rendering: z7 shows strong edges, no-go and ground-up tints (floor <= 3,500 m above
  local terrain); z8 adds MATZ/gliding/free-flight notice and high-floor edges;
  z10 adds quiet tints and floor labels. The threshold uses terrain in metres
  before display exaggeration. While 3D loads it uses the same coarse DEM as 2D.
  Layer order lives in
  [sky-layer-order.ts](../sky/sky-layer-order.ts).
- Tap the point card's airspace or nearby badge to rotate a
  [cross-section](airspace-inspector.tsx). The Windgram projects flight levels
  with hourly pressure. The [XC profile](airspace-query.ts) uses conservative
  lower and upper bounds and checks crossings between samples. Terrain gaps
  leave affected AGL boundaries unknown.
- [Offline packs](../packs/pack-assets.ts) store tiles for the deployed tag.
  After a release, a pack needs the new tiles to count as complete.

For local runs, copy `tiles/` to `apps/preview/public/airspace/<tag>/` and set
`VITE_AIRSPACE=<tag>`. See
[operations](../../../../../docs/operations.md#airspace-data) for publishing.

[Delivery study](../../../../../docs/research/airspace-delivery.md) compares
Pages files with an archive behind the same tile URLs.
