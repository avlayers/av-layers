# `@av/xc`

How far a wing can fly from each cell in a day, and the best tasks from a launch.

```ts
import { buildMapDataXcLattice, solveXcGrid, suggestXcRoutes } from '@av/xc';

const lattice = await buildMapDataXcLattice(mapData); // climb, ceiling and hazards by cell and hour
const reach = solveXcGrid(lattice);
const tasks = suggestXcRoutes(lattice, { lat, lon });
```

Give the lattice an airspace index and both respect it.

[Science](../../docs/science.md#xc-reach) owns the method and thresholds.
