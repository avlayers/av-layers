# `@av/forecast`

Turns one normalized model frame into lift, convergence, stars and rain on a grid.

```ts
import type { CoverageMask } from '@av/contracts';
import type { NormalizedFrame } from '@av/forecast/inputs';
import { deriveFrame } from '@av/forecast/frame';

export function calculateLift(frame: NormalizedFrame, mask: CoverageMask) {
  return deriveFrame(frame, mask, {
    layers: ['usable-lift-msl', 'usable-lift-agl']
  });
}
```

- **In:** arrays in the units of `NORMALIZED_INPUTS`, each with a mask of its
  missing values. `validateNormalizedFrame` checks shapes and axes.
- **Out:** values and status flags for each requested layer, by default lift, and
  rain when the frame has it. Stars and storm levels need a `starModel`.
- Dark cells have no lift. `daylightOnly: false` solves them too.

`preparePackedTerrainColumns` repeats the solve on fine terrain, where a valley
floor can lie far below the model's ground.

[Science](../../docs/science.md#terrain-columns) owns the methods,
[data](../../docs/data.md) the output units and flags.
