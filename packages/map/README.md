# `@av/map`

The map of the web app: land, canvases above it, gestures and the 3D view.

```ts
import { Stage } from '@av/map';
import { createLand } from '@av/map/maplibre';
import { land } from '@av/tokens';

const stage = new Stage(view, hands, paint); // paint(stage, parts) runs once per frame
stage.use(createLand({ look: land.stone, workerUrl, heights })); // heights: URL of the height tiles
```

Forecasts, launches and panes stay with the caller. `paint` draws them on named
canvases such as `stage.sheet('colours')` and `stage.sheet('lines')`.
