# `@av/sky`

Reads the air of an hour and draws it: sun, lift, cloud, inversions, freezing
level, rain, wave and wind as one picture of a day at a launch.

```ts
import { read, paintDay, readDay, type Hour } from '@av/sky';

const air = read(hour);          // lift, clouds, lids, fog, shear; what is missing
const day = readDay(hours);      // things followed through the day
const art = paintDay(day, place, frame);   // the inside of an <svg>
```

An [`Hour`](src/hour.ts) is metres, m/s and °C, with `null` for every number a
forecast lacks. The painters draw `null` as absent and never as zero.

- [read](src/read/index.ts): what one hour of air holds.
  [day](src/day/index.ts): what a day of them does.
  [probe.ts](src/probe.ts): the air at one height.
- [rules.ts](src/rules.ts): what counts as lift, cloud, fog or a storm, each
  threshold once.
- [shapes](src/shapes/index.ts), [words.ts](src/words.ts): one sign and one
  name for each thing.
- [paint/now](src/paint/now/index.ts), [paint/day](src/paint/day/index.ts): an
  hour at a launch and the day by height. A picture is a list of layers from
  the back to the front; each takes what was measured once for all of them and
  returns SVG. Beside them the [sounding](src/paint/column.ts),
  [flat ground](src/paint/field.ts) and [measured wind](src/paint/live.ts).
- [strain.ts](src/strain.ts): how near a wind comes to a limit.
- [test/skies.ts](test/skies.ts) reads the recorded forecasts of
  [`@av/windgram`](../windgram/README.md).
