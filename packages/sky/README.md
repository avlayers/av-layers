# `@av/sky`

Draws the [air](../air/README.md) over a place as SVG.

```ts
import { readDay } from '@av/air';
import { paintDay } from '@av/sky';

const svg = paintDay(readDay(hours), place, frame); // content of an <svg>
```

Drawings leave a gap for a missing value or hatch it.

Drawings carry geometry, class names and data attributes. The stylesheet of the
package gives them colours, lines and fonts.
