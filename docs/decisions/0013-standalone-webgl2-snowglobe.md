# 0013. Render the 30 km 3D launch, glide, and route basin in a lazy standalone WebGL2 canvas

**Status:** superseded by `@av/route3d`, 2026-12-31

## Context

Pilots inspecting a launch, checking glide clearance across a valley, or
stepping through XC turnpoints benefit from one 30 km 3D basin showing Mapterhorn
terrain relief, satellite imagery, raymarched volumetric clouds, wind-drifted
Lenschow thermal columns, sounding wind rungs, upslope ridge-lift arrows,
OpenAIP airspace curtains, and a terrain-avoiding glide ring over the shared
Clock.

MapLibre GL JS renders the 2D map and its optional terrain pitch, while
`@deck.gl` / `@luma.gl` renders the 2D wind particle deck. Embedding a 3D
`RG8` volumetric cloud raymarcher, local circular basin clipping, and custom
subcloud orbit framing inside a MapLibre `CustomLayerInterface` couples shaders
to MapLibre's internal Mercator depth buffer and projection matrices across
major releases. General 3D scene engines (such as Three.js, >150 KB gzip) exceed
the preview lazy feature budget.

## Decision

Render the 30 km 3D basin in a focused WebGL2
feature (now superseded by the shared [`@av/route3d`](../../packages/route3d/src/index.ts)
engine mounted via [route-3d-view.tsx](../../apps/preview/src/features/route/route-3d-view.tsx)), loaded on demand
as a single lazy chunk:

- **Lazy Gate 0–1 boundary:** the WebGL2 renderer, shaders, scene geometry
  builder, tile loaders, single-frame forecast loader, and stylesheet load only
  when the pilot opens `3D view` or visits a `&3d=1` link, keeping `Entry JS`,
  `First-forecast JS`, and `Service worker` within existing caps.
- **Single-owner domain math & catalogs:** thermal profiles come from
  `@av/soaring` and `@av/contracts/units`, route kinematics from `@av/client`.
  Glide reach, ridge thresholds, launch fit, hazards, launches, Mercator helpers
  and airspace limits come from the features of the 2D map that own them.
- **On-demand single-frame loading & bounded WebGL2 lifecycle:** each selected
  Clock hour loads on demand (`100 ms` scrub debounce, `<= 16` cached
  `64 × 64 × 48` `RG8` frames + `64 × 64` lift/climb/LCL grids within `<= 8 MiB`), while mobile and cellular
  links use a single `z11` satellite pass. While 3D is open, `.map` hides above
  the live `#clock-foot`; the renderer rests at 0 fps when stationary, hidden,
  idle, or under `prefers-reduced-motion`, handles `webglcontextlost` /
  `webglcontextrestored`, deletes all programs/textures/buffers/VAOs, calls
  `WEBGL_lose_context` on close, and releases DEM, ridge, and 3D frame caches on
  unmount.

## Consequences

- The 3D view ships in one compact lazy JS chunk and CSS chunk with zero new
  runtime dependencies and zero extra service-worker precache entries.
- Custom GLSL `#version 300 es` shaders, pure CPU scene geometry builders, and
  orbit/touch controls are maintained and unit-tested in-repo.
- The 3D view covers a 30 km local Cartesian disc (`1.24×` vertical scale);
  continent-scale browsing remains on the 2D MapLibre map.

## Revisit when

MapLibre exposes a stable public volumetric / 3D custom-pass API covering 3D
textures and depth compositing without internal projection coupling, or the 3D
basin expands beyond a local launch/route disc into continuous global roaming.
