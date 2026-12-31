# `@av/route3d`

Framework-agnostic 3D route explorer and live-weather fly-along renderer for both v2 (`@av/web`) and v1 (`@av/preview`). Loads lazily on first use and renders Quadtree Multi-LOD terrain, volumetric atmosphere and spatial 4D clouds (`@takram/three-atmosphere`, `@takram/three-clouds`), verdict-coloured flight paths, 3D airspace walls, silk wind flow, and clickable 3D anchors.

```ts
import { createRoute3DViewer } from '@av/route3d';

const viewer = createRoute3DViewer(container, { onMetresChange, onCameraChange });
viewer.updateData(routeData);
```

Host apps own forecast data, units, colours and URL state; `@av/route3d` takes plain SI samples and theme colours and emits progress, camera and anchor events back.

`@av/route3d/console` is the Preact console both apps show under the 3D view. Its taps carry `data-act` commands (`relief-play`, `relief-mode:chase`, …): v2 runs them as commands, v1 passes `onAct`. `console.css` styles it from `--r3d-*` variables that each app maps from its tokens.
