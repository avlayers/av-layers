# `@av/sky`

Reads lift, clouds, inversions, freezing level, precipitation, wave and wind from
forecast hours, and draws them as SVG.

```ts
import { paintDay, read, readDay, type Hour } from '@av/sky';

const air = read(hour);                    // one hour
const day = readDay(hours);                // layers and events with a duration
const svg = paintDay(day, place, frame);   // content of an <svg>
```

An `Hour` is in m, m/s and °C, with `null` for missing values. Drawings leave a gap
for `null` or hatch it.

Drawings carry geometry, class names and data attributes. The stylesheet of the
package gives them colours, lines and fonts.
