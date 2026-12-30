# `@av/air`

Reads lift, clouds, inversions, freezing level, precipitation, wave and wind from
forecast hours.

```ts
import { read, readDay, type Hour } from '@av/air';

const air = read(hour);      // one hour
const day = readDay(hours);  // layers and events with a duration
```

An `Hour` is in m, m/s and °C, with `null` for missing values. `RULES` has the
thresholds of lift, cloud, fog, wave and storms.

[`@av/sky`](../sky/README.md) draws the result.
