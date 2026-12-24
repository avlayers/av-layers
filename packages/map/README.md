# `@av/map`

The map of the web app: land under a stack of canvases, and marks above them.

```ts
import { Stage } from '@av/map';
import { createLand } from '@av/map/maplibre';

const stage = new Stage(view, hands, paint);   // paint(stage) runs once a frame
stage.use(createLand({ look: 'stone', workerUrl }));
```

It knows nothing of forecasts, launches or panes. `paint` draws on
`stage.sheet('colours')` and its neighbours with `sampleGrid`, `paintGrid`,
`Flow`, `barb` and `writeNames`; `Room` keeps marks, names and numbers apart.

- [stage.ts](src/stage.ts): camera, fingers, sheets.
- [maplibre.ts](src/maplibre.ts): the land from OpenFreeMap and Mapterhorn, in
  the five looks of [style.ts](src/style.ts).
- [relief](src/relief/index.ts): the same ground in 3D, with air over it.
