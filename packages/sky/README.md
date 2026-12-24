# `@av/sky`

Reads the air of an hour and draws it: sun, lift, cloud, inversions, freezing
level, rain, wave and wind as one picture of a day at a launch.

```ts
import { read, paintDay, readDay, type Hour } from '@av/sky';

const air = read(hour);          // lift, clouds, lids, fog, shear; what is missing
const day = readDay(hours);      // things followed through the day
const art = paintDay(day, place, frame);   // { defs, body } of an SVG
```

An [`Hour`](src/hour.ts) is metres, m/s and °C, with `null` for every number a
forecast lacks. The painters draw `null` as absent and never as zero.

- [read.ts](src/read.ts): what one hour of air holds. [day.ts](src/day.ts): what
  a day of them does. [probe.ts](src/probe.ts): the air at one height.
- [rules.ts](src/rules.ts): every threshold, once.
- [shapes.ts](src/shapes.ts), [words.ts](src/words.ts): one sign and one name
  for each thing.
- `paint-*.ts`: an hour at a launch, the day, a sounding, flat ground, measured
  wind.
- [test/skies.ts](test/skies.ts) reads the recorded forecasts of
  [`@av/windgram`](../windgram/README.md).
