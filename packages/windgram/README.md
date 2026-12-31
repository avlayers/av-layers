# `@av/windgram`

The charts of a point in v1: Windgram, Meteogram and Sounding, and the route
profile.

```ts
import { disposePointWindgram, renderPointWindgram } from '@av/windgram';

const update = renderPointWindgram(container, { frames, siteTerrain }, build, {
  point, frameId, unitSystem, totalFrames, loading, onFrame: id => selectFrame(id)
});
update(nextFrameId);
disposePointWindgram(container);
```

Rendering again into the same container refreshes the chart while the build and
the point stay the same.

[`@av/charts`](../charts/README.md) draws the Windgram and the Sounding.
[`view.ts`](src/view.ts) gives it the point's hours, ground and airspace, and
[`charts.tsx`](src/charts.tsx) mounts it with the values line, pointer, touch and
keys. The Meteogram and the route profile are drawn here.

`@av/windgram/guide` has the keys and the example skies of the Guide.
