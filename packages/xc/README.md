# @av/xc

Space-time Lagrangian cross-country reach and multi-mode task optimization over `map-data` forecast lattices.

```ts
import { buildMapDataXcLattice, solveXcGrid, suggestXcRoutes } from '@av/xc';
```

## Modules

- [polar.ts](src/polar.ts): wing polars (`pg-club`, `pg-sport`, `pg-comp`, `hang-glider`), MacCready inter-thermal airspeed, and crosswind-compensated ground speed.
- [solar-day.ts](src/solar-day.ts): selects frames within the [XC solar day](../contracts/src/xc-solar.ts) and the forecast horizon.
- [lattice.ts](src/lattice.ts): `XcLattice` construction from `map-data` pyramids (`buildMapDataXcLattice`) and shared `evaluateXcCellHour` meteorology.
- [grid-solver.ts](src/grid-solver.ts) computes open reach with `solveXcOpenGrid` after applying airspace limits.
- [triangle-field.ts](src/triangle-field.ts) adds closed triangles to that pass in `solveXcGrid`. Both fields share the prepared lattice.
- [candidate-graph.ts](src/candidate-graph.ts): radially stratified high-energy land turnpoint extraction and pairwise geodesic tables.
- [leg-evaluator.ts](src/leg-evaluator.ts): Voronoi-DDA leg and launch-climb trajectory integrator with exact Leg-1 replay caching.
- [task-optimizer.ts](src/task-optimizer.ts): perimeter-sorted branch-and-bound optimizer (`suggestXcRoutes`) for `fai`, `flat`, `oar`, and `open` tasks.
