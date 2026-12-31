# `@av/route3d`

Framework-agnostic 3D route explorer and live-weather fly-along renderer for both v2 (`@av/web`) and v1 (`@av/preview`). Loads lazily on first use and renders Quadtree Multi-LOD terrain, volumetric atmosphere and spatial 4D clouds (`@takram/three-atmosphere`, `@takram/three-clouds`), verdict-coloured flight paths, 3D airspace walls, silk wind flow, and clickable 3D anchors.

```ts
import { createRoute3DViewer } from '@av/route3d';

const viewer = createRoute3DViewer(container, { onMetresChange, onCameraChange });
viewer.updateData(routeData);
```

Host apps own forecast data, units, colours, URL state and UI chrome; `@av/route3d` takes plain SI samples and theme colours and emits progress, camera and anchor events back.
