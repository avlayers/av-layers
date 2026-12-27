# 0013. Render the 30 km 3D launch, glide, and route basin in a lazy standalone WebGL2 canvas

**Status:** accepted, 2026-12-27

## Context

Pilots inspecting a launch, checking glide clearance across a valley, or
stepping through XC turnpoints benefit from one 30 km 3D basin showing Mapterhorn
terrain relief, satellite imagery, raymarched volumetric clouds, wind-drifted
Lenschow thermal columns, sounding wind rungs, upslope ridge-lift arrows,
OpenAIP airspace curtains, and a terrain-avoiding glide ring over the shared
Clock.

MapLibre GL JS renders the 2D map and its optional terrain pitch
([terrain-view.ts](../../apps/preview/src/features/map/terrain-view.ts)), while
`@deck.gl` / `@luma.gl` renders the 2D wind particle deck. Embedding a 3D
`RG8` volumetric cloud raymarcher, local circular basin clipping, custom orbit
framing under cloud base, and 1-tap PNG capture inside a MapLibre
`CustomLayerInterface` couples shaders to MapLibre's internal Mercator depth
buffer and projection matrices across major releases. General 3D scene engines
(such as Three.js, >150 KB gzip) exceed the preview lazy feature budget.

## Decision

Render the 30 km 3D basin in a purpose-built lazy WebGL2 module,
[snowglobe-gl.ts](../../apps/preview/src/features/snowglobe/snowglobe-gl.ts),
loaded on demand behind [snowglobe-view.tsx](../../apps/preview/src/features/snowglobe/snowglobe-view.tsx):

- **Lazy Gate 0–1 boundary:** the WebGL2 renderer, tile loaders, forecast loader,
  and stylesheet load only when the pilot opens `3D view` or visits a `&3d=1`
  link (`Entry JS: 68,961 / 74,000 B`, `First-forecast JS: 783,292 / 794,600 B`,
  within existing caps).
- **Single-owner domain math:** thermal profiles come from `@av/soaring` and
  `@av/contracts/units`, glide reach and paths from
  [glide-model.ts](../../apps/preview/src/features/glide/glide-model.ts), ridge
  thresholds from
  [ridge-rules.ts](../../apps/preview/src/features/ridge/ridge-rules.ts), launch
  wind fit from
  [launch-fit.ts](../../apps/preview/src/features/sites/launch-fit.ts), route
  kinematics from
  [route-model.ts](../../apps/preview/src/features/route/route-model.ts), and
  airspace limits from
  [airspace-query.ts](../../apps/preview/src/features/airspace/airspace-query.ts).
- **Bounded WebGL2 & memory lifecycle:** while 3D is open, `.map` hides above
  the live `#clock-foot`; the renderer sleeps at 0 fps when hidden, idle, or
  under `prefers-reduced-motion`, handles `webglcontextlost` /
  `webglcontextrestored`, deletes all programs/textures/buffers/VAOs, calls
  `WEBGL_lose_context` on close so mobile browsers never accumulate contexts,
  and releases DEM, site, ridge, and 3D frame caches on unmount.

## Consequences

- The 3D view (renderer, data loader, tile loader, and HUD) ships in a ~58 KB
  gzip lazy JS chunk and ~2.7 KB gzip CSS chunk with zero new runtime
  dependencies.
- Custom GLSL `#version 300 es` shaders and orbit/touch controls are maintained
  and tested in-repo.
- The 3D view covers a 30 km local Cartesian disc (`1.24×` vertical scale);
  continent-scale browsing remains on the 2D MapLibre map.

## Revisit when

MapLibre exposes a stable public volumetric / 3D custom-pass API covering 3D
textures and depth compositing without internal projection coupling, or the 3D
basin expands beyond a local launch/route disc into continuous global roaming.
