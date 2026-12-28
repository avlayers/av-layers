# `@av/map`

The map of the web app: land, canvases above it, gestures, and the 3D view.

```ts
import { Stage } from '@av/map';
import { createLand } from '@av/map/maplibre';
import { land } from '@av/tokens';

const stage = new Stage(view, hands, paint); // paint(stage, parts) runs once per frame
stage.use(createLand({ look: land.stone, workerUrl, heights })); // heights: URL of the height tiles
```

The package does not know forecasts, launches or panes. `paint` draws on the
canvases `stage.sheet('colours')`, `stage.sheet('lines')` and others.

- [stage.ts](src/stage.ts): camera, gestures and canvases.
  [gestures.ts](src/gestures.ts): taps, drags, pinches and long presses.
- [colours.ts](src/colours.ts), [flow.ts](src/flow.ts), [winds.ts](src/winds.ts),
  [names.ts](src/names.ts), [values.ts](src/values.ts): coloured layers, wind
  trails, barbs, labels, and highest and lowest values.
- [hatch.ts](src/hatch.ts): hatching over areas without data or with a hazard.
- [marks.ts](src/marks.ts), [room.ts](src/room.ts): place marks and labels without
  overlap.
- [maplibre.ts](src/maplibre.ts): the land from OpenFreeMap and Mapterhorn, in the
  styles of [style.ts](src/style.ts).
- [relief/](src/relief/index.ts): the 3D view (WebGL).
