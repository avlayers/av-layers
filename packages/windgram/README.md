# `@av/windgram`

Draws the Windgram, Sounding, Meteogram and route profile.

```ts
import { disposePointWindgram, renderPointWindgram } from '@av/windgram';

const update = renderPointWindgram(container, { frames, siteTerrain }, build, {
  point, frameId, unitSystem, totalFrames, loading, onFrame: id => selectFrame(id)
});
update(nextFrameId);
disposePointWindgram(container);
```

Rendering again into the same container refreshes the chart while the build and
the point stay the same. A build without profiles gets a simpler chart of its
sampled values.

`SCENARIOS` and `@av/windgram/guide-examples` serve the synthetic cases and chart keys;
`REAL_DAYS` holds the recorded ones. The **Examples** link in the chart key shows them all,
and `pnpm windgram:example` records another day.
