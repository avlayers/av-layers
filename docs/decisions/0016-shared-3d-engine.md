# 0016. Render the 3D view of both web apps with one three.js engine

**Status:** accepted, 2026-12-31

## Context

v1 drew its 3D basin with the custom WebGL2 renderer of
[0013](0013-standalone-webgl2-snowglobe.md); v2 drew its own relief in
`packages/map`. Two renderers meant two sets of shaders, tile loaders and
gestures, and neither drew volumetric cloud, aerial perspective or a flight
along a route. Pilots need one 3D view of a launch, a glide or a route, with the
same place, time, model and units in both apps.

## Decision

[`@av/route3d`](../../packages/route3d/README.md) renders the 3D view for
[v1](../../apps/preview/src/features/route/route-3d-view.tsx) and
[v2](../../apps/web/src/relief/route3d-host.ts). Each app maps its own forecast,
units and colours into the [contract](../../packages/route3d/src/contract.ts).

- **Libraries:** `three` 0.172.0, `postprocessing` 6.39.6,
  `@takram/three-atmosphere` 0.19.1, `@takram/three-clouds` 0.7.6 and
  `@takram/three-geospatial` 0.9.1, pinned in
  [package.json](../../packages/route3d/package.json).
- **What it beats:** the custom WebGL2 renderer of 0013 has no atmosphere or
  volumetric cloud and ships only in v1. MapLibre terrain tilt couples custom
  passes to MapLibre's projection and depth buffer. CesiumJS and deck.gl bring
  globe streaming and data layers that the 3D view does not use, at a larger
  download.
- **Cost:** the 3D chunk is about 248,000 B gzip in v1 and 237,000 B in v2. It loads on first open;
  the [service worker](0006-service-worker.md) then keeps it, and stores it with
  a pack.
- **Tiles:** heights from Mapterhorn; imagery from the app's own satellite tiles
  ([apps/tiles](../../apps/tiles/README.md)).
- **Memory:** decoded heights share one LRU of 48 tiles × 512 KB.
- **Without a GPU:** the atmosphere takes over 40 s to prepare on the CPU, so
  `defaultQuality` opens with plain sky and ground. Clouds: Off does the same on
  any device.
- **Idle:** the engine renders a frame only after a change of camera, data or
  motion.

## Consequences

- One engine, one set of gestures and one licence notice serve both apps.
- three.js upgrades follow the `@takram` releases that support them.
- No WebGL closes the view with the app's hint.
- The ground shows satellite imagery, not the 2D map layer. v2's old relief
  tint (layer colours, XC hazard, no-data hatching) went with the old engine
  in #2246 and stays out: the owner found it not useful in 3D (2027-01-01).

## Revisit when

The 3D chunk outgrows the lazy feature budget, or MapLibre gains a stable public
3D pass with volumetric textures and depth compositing.
