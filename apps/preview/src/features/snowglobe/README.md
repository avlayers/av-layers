# 3D launch, glide, and route view

Renders a lazy 30 km WebGL2 3D basin above the live Clock for launch inspection,
glide reach, airspace clearance, and multi-turnpoint XC routes.

```sh
pnpm test apps/preview/src/features/snowglobe
```

[app.tsx](../../shell/app.tsx) lazy-loads [snowglobe-view.tsx](snowglobe-view.tsx)
on demand from the [point card](../point/point-card.tsx) `⋯ → 3D view` action,
the [glide panel](../glide/glide-panel.tsx) header, the
[route strip](../route/route-strip.tsx) toolbar, or `&3d=1` deep links
([snowglobe-state.ts](../../app/snowglobe-state.ts)).

## Modules

- **State & URL** ([snowglobe-state.ts](../../app/snowglobe-state.ts)): syncs
  `3d=1` and camera, glide, ridge, and airspace query parameters (`3da`, `3de`,
  `3dg`, `3dtol`, `3dt`, `3dr`, `3das`) through [url-wiring.ts](../../app/url-wiring.ts).
- **Tiles** ([snowglobe-tiles.ts](snowglobe-tiles.ts)): loads Mapterhorn
  Terrarium `z11`/`z10` DEM (`177 × 177`), progressive satellite drape via
  [basemap.ts](../map/basemap.ts), 50 m ridge response tiles, `z6` launch POIs,
  and `z7` OpenAIP airspace volumes via [airspace-query.ts](../airspace/airspace-query.ts).
- **Forecast** ([snowglobe-data.ts](snowglobe-data.ts)): fetches `8 × 8` lift
  and cloud `/samples`, `4 × 4` spatial wind `/samples`, and vertical `/profile`
  levels through `ApiClient`, falling back to `point.series` offline or while
  spatial reads warm. Builds the `96 × 96 × 56` `RG8` volumetric cloud texture
  across valley fog, flat-base cumulus, congestus, altocumulus, and cirrus.
- **Renderer** ([snowglobe-gl.ts](snowglobe-gl.ts)): custom WebGL2 scene
  drawing terrain relief, raymarched 3D clouds, wind-drifted Lenschow thermal
  columns, launch wind-sector fans, terrain-following wind filaments, valley/LZ
  windsocks, upslope ridge-lift arrows, airspace curtains and breach rings, XC
  turnpoint cylinders, and a `129 × 129` 3D terrain-avoiding Dijkstra glide ring.
  Pauses at 0 fps when hidden or idle.
