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
  Terrarium `z11`/`z10` DEM (`177 × 177` at `1.24×` vertical scale), progressive
  satellite drape via [basemap.ts](../map/basemap.ts), 50 m ridge response tiles,
  catalogued and saved launch POIs via [site-catalog.ts](../sites/site-catalog.ts),
  and `z7` OpenAIP airspace volumes via [airspace-query.ts](../airspace/airspace-query.ts).
- **Forecast** ([snowglobe-data.ts](snowglobe-data.ts)): fetches `8 × 8` lift
  and cloud `/samples`, `4 × 4` spatial wind `/samples`, and vertical `/profile`
  levels through `ApiClient`, with `point.series` fallback while spatial reads
  load. Builds the `96 × 96 × 56` `RG8` volumetric cloud texture across valley
  fog, flat-base cumulus, congestus, altocumulus, and cirrus.
- **Renderer** ([snowglobe-gl.ts](snowglobe-gl.ts)): WebGL2 scene drawing
  terrain relief, raymarched 3D clouds, wind-drifted Lenschow thermal columns
  (`@av/soaring`), launch wind-sector fans ([launch-fit.ts](../sites/launch-fit.ts)),
  terrain-following wind filaments, pinned-target LZ windsocks, upslope
  ridge-lift arrows ([ridge-rules.ts](../ridge/ridge-rules.ts)), airspace
  curtains and breach rings, XC turnpoint cylinders ([model.ts](../../../../../packages/client/src/route/model.ts)),
  and a `129 × 129` 3D terrain-avoiding glide ring ([glide-model.ts](../glide/glide-model.ts)).
  Sleeps at 0 fps when hidden, idle, or under `prefers-reduced-motion`.
