# `@av/map`

The map of the web app: land, canvases above it, gestures, and the 3D view.

```ts
import { Stage } from '@av/map';
import { createLand } from '@av/map/maplibre';

const stage = new Stage(view, hands, paint); // paint(stage) runs once per frame
stage.use(createLand({ look: 'stone', workerUrl }));
```

The package has no knowledge of forecasts, launches or panes. `paint` draws on
the canvases `stage.sheet('colours')`, `stage.sheet('marks')` and others.

- [stage.ts](src/stage.ts): camera, gestures and canvases.
  [fingers.ts](src/fingers.ts): taps, drags, pinches and long presses.
- [colours.ts](src/colours.ts), [flow.ts](src/flow.ts), [winds.ts](src/winds.ts),
  [names.ts](src/names.ts), [values.ts](src/values.ts): coloured layers, wind
  trails, barbs, labels, and highest and lowest values.
- [marks.ts](src/marks.ts), [room.ts](src/room.ts): place marks and labels without
  overlap.
- [maplibre.ts](src/maplibre.ts): the land from OpenFreeMap and Mapterhorn, in the
  styles of [style.ts](src/style.ts).
- [relief/](src/relief/index.ts): the 3D view (WebGL).
