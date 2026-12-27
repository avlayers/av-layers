# @av/xc

Space-time Lagrangian cross-country reach and multi-mode task optimization over `map-data` forecast lattices.

```ts
import { buildMapDataXcLattice, solveXcGrid, suggestXcRoutes } from '@av/xc';
```

## Modules

- [polar.ts](src/polar.ts): wing polars (`pg-club`, `pg-sport`, `pg-comp`, `hang-glider`), MacCready inter-thermal airspeed, and crosswind-compensated ground speed.
- [solar-day.ts](src/solar-day.ts): 03:00 local solar day framing (`localSolarDayWindow`, `solarDayIndex`, `selectSolarDayFrames`).
- [lattice.ts](src/lattice.ts): `XcLattice` construction from `map-data` pyramids (`buildMapDataXcLattice`) and shared `evaluateXcCellHour` meteorology.
- [grid-solver.ts](src/grid-solver.ts): Float32 16-direction space-time backward DP (`solveXcGrid`) with solar-day horizon reset, latitude scaling, dateline wrapping, and 3-leg space-time closed-triangle evaluation.
- [candidate-graph.ts](src/candidate-graph.ts): radially stratified high-energy land turnpoint extraction and pairwise geodesic tables.
- [leg-evaluator.ts](src/leg-evaluator.ts): Voronoi-DDA leg and launch-climb trajectory integrator with exact Leg-1 replay caching.
- [task-optimizer.ts](src/task-optimizer.ts): perimeter-sorted branch-and-bound optimizer (`suggestXcRoutes`) for `fai`, `flat`, `oar`, and `open` tasks.
