# Airspace

openAIP airspace (CC BY-NC 4.0) cut into vector tiles for the map, Windgram,
and route profile.

```sh
pnpm airspace:fetch output/airspace/raw    # per-country exports; with OPENAIP_API_KEY, verified against API
pnpm airspace:build output/airspace/raw output/airspace/next [previous build dir] [--accept-shrink]
```

## Build and format

- [airspace-format.ts](airspace-format.ts): owns inclusion rules
  (`airspaceKind`), published limits (`airspaceLimit`, `limitText`),
  conservative floor (`floorLowM`), short names (`shortName`), and tile
  properties (`AreaProps`, `LabelProps`) at `TILE_ZOOM` and `TILE_EXTENT`.
- [scripts/airspace.ts](../../../../../scripts/airspace.ts): writes tiles plus
  `counts.json`, `index.json`, `report.json`, and `diff.md`. `shrinkGuard`
  rejects builds that lose > 5% of total airspace or > 20% in any country.
- Area tile v2 stores OpenAIP type for TMZ and RMZ in `e` so point cards list
  equipment requirements beside flight limits and charts draw dashed bounds; v1
  radio zones stay generic.

## Runtime

- [airspace-channel.ts](airspace-channel.ts) lazy-loads
  [airspace-layer.ts](airspace-layer.ts) when `Layers → Airspace` (`Z`) is enabled.
  Tiles load from `/airspace/<AIRSPACE_TAG>/7/<x>/<y>.pbf` via the `av-airspace`
  protocol (missing tiles resolve empty).
- Rendering: z7 shows strong edges and ground-up tints (floor <= 3,500 m above
  local terrain); z8 adds MATZ/gliding/free-flight notice and high-floor edges;
  z10 adds quiet tints and floor labels. Layer order lives in
  [sky-layer-order.ts](../sky/sky-layer-order.ts).
- [airspace-query.ts](airspace-query.ts) (lazy) and
  [airspace-tiles.ts](airspace-tiles.ts) decode the same tiles for Windgram and
  route profile airspace bounds (flight levels use hourly pressure; routes
  sample every ~100 m).
- Offline packs store the deployed tag's tiles and replace them on the next
  online sync (skipped on Save-Data or 2G).

For local runs, copy `tiles/` to `apps/preview/public/airspace/<tag>/` and set
`VITE_AIRSPACE=<tag>`. See
[operations](../../../../../docs/operations.md#airspace-data) for publishing.
