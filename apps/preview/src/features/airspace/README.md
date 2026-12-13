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
- `airspace-channel.ts` loads `airspace-layer.ts` the first time the ⋯ Airspace switch (`Z`) is on. The layer reads
  `/airspace/<AIRSPACE_TAG>/7/<x>/<y>.pbf` through the `av-airspace` protocol, which answers tiles absent from
  `tiles.json` as empty. It draws from z8: edges (dashed for radio, caution and notice zones), a tint band inside strong
  areas (floor at most 3,500 m; at z8–z9 only no-go, caution and ground-up ones), and floor labels from z10. Higher
  floors keep a faint edge. Layer order: `sky-layer-order.ts`.
- Local runs: lay out a build's tiles under `apps/preview/public/airspace/<tag>/` as the deploy's Fetch airspace step
  does, and start the app with `VITE_AIRSPACE=<tag>`.
- Offline packs hold the deployed tag's tiles; the sync that follows the next online start replaces them.
- Publishing: [operations](../../../../../docs/operations.md#airspace-data).
