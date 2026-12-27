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
  Terrarium `z11`/`z10` DEM (`177 × 177` at `1.24×` vertical scale), constrained-safe
  satellite drape via [basemap.ts](../map/basemap.ts), 50 m ridge response tiles,
  catalogued and saved launch POIs via single-owner
  [site-catalog.ts](../sites/site-catalog.ts), Mercator helpers via
  [mercator.ts](../map/mercator.ts), and `z7` OpenAIP airspace volumes via
  [airspace-query.ts](../airspace/airspace-query.ts).
- **Forecast** ([snowglobe-data.ts](snowglobe-data.ts)): loads a single hour's
  `8 × 8` lift/cloud `/samples`, `4 × 4` spatial wind `/samples`, and canonical
  `terrain.center` `/profile` sounding on demand (`100 ms` Clock scrub debounce),
  reusing co-located `PointSeries` soundings. Synthesizes a `64 × 64 × 48` `RG8`
  volumetric cloud texture with hoisted per-column 2D FBM sky-cover masks and
  vertical slab integration across valley fog, flat-base cumulus, stratus,
  altocumulus, and wind-streaked cirrus.
- **Shaders** ([snowglobe-shaders.ts](snowglobe-shaders.ts)): WebGL2
  `#version 300 es` programs sharing a common Rayleigh/Mie horizon sky model and
  exact `uLiftTex.a` LCL Cumulus base clipping.
- **Scene geometry & glide** ([snowglobe-scene.ts](snowglobe-scene.ts)): pure
  CPU builders for wind-drifted Lenschow thermal columns (`@av/soaring`),
  sounding wind rungs, launch wind-sector fans
  ([launch-fit.ts](../sites/launch-fit.ts)), crossed-vane upslope ridge-lift
  arrows ([ridge-rules.ts](../ridge/ridge-rules.ts)), airspace curtains and
  per-`Part` scanline-unioned TMA floor shelves, XC turnpoint cylinders
  ([model.ts](../../../../../packages/client/src/route/model.ts)), and the
  `129 × 129` 3D terrain-avoiding glide ring
  ([glide-model.ts](../glide/glide-model.ts)).
- **Renderer & pins** ([snowglobe-gl.ts](snowglobe-gl.ts),
  [snowglobe-pins.tsx](snowglobe-pins.tsx)): WebGL2 lifecycle, camera
  orbit/ray-pick, terrain-curved wind filaments, projected DOM pins, safe
  attribution parsing, and `0 fps` stationary/idle sleep.
