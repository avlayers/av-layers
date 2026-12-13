# Airspace

openAIP airspace (CC BY-NC 4.0) for free-flight pilots, cut into map tiles.

```sh
pnpm airspace:fetch output/airspace/raw    # per-country exports; with OPENAIP_API_KEY, checked against the API
pnpm airspace:build output/airspace/raw output/airspace/next [previous build dir] [--accept-shrink]
```

- `airspace-format.ts` owns the rules and the tile contract: which openAIP types, classes and activities draw and how
  (`airspaceKind`), limits as published (`airspaceLimit`, `limitText`), the conservative floor (`floorLowM`), short
  names (`shortName`), and the tile layers' properties (`AreaProps`, `LabelProps`) at `TILE_ZOOM` and `TILE_EXTENT`.
- `scripts/airspace.ts` writes the tiles with `counts.json`, `index.json`, `report.json` and `diff.md`. The shrink
  guard (`shrinkGuard`) stops a build that loses over 5% of all airspace or 20% of a country's.
- Publishing: [operations](../../../../../docs/operations.md#airspace-data).
