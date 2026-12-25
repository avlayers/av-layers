# `@av/sky`

Derives lift, clouds, inversions, freezing level, precipitation, wave and wind
from a forecast hour, and draws them as SVG.

```ts
import { paintDay, read, readDay, type Hour } from '@av/sky';

const air = read(hour);                    // one hour
const day = readDay(hours);                // layers and events with a duration
const svg = paintDay(day, place, frame);   // content of an <svg>
```

An [`Hour`](src/hour.ts) is in m, m/s and °C, with `null` for missing values.
Drawings leave a gap for `null` or hatch it.

- [read/](src/read/index.ts): the air of one hour. [day/](src/day/index.ts): the
  air of a day. [probe.ts](src/probe.ts): the air at one height.
- [rules.ts](src/rules.ts): every threshold for lift, clouds, fog and storms.
- [paint/now/](src/paint/now/index.ts): the picture of an hour at a launch.
  [paint/day/](src/paint/day/index.ts): a day by height.
  [column.ts](src/paint/column.ts): the sounding.
  [field.ts](src/paint/field.ts): an hour above flat ground.
  [live.ts](src/paint/live.ts): measured wind.
- [shapes/](src/shapes/index.ts): shapes that several drawings share.
- [words.ts](src/words.ts): the name and explanation of every symbol.
- [svg.ts](src/svg.ts): helpers for SVG text. Drawings set geometry, class names
  and data attributes. [sky.css](sky.css) sets their colours, lines and fonts.
- [math.ts](src/math.ts), [cache.ts](src/cache.ts): interpolation, wind vectors,
  directions, and a cache with a limited size. Also used by the other packages.
- [test/skies.ts](test/skies.ts): the example days, from
  [`@av/windgram`](../windgram/README.md).
