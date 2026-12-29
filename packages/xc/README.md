# @av/xc

Space-time Lagrangian cross-country reach and multi-mode task optimization over `map-data` forecast lattices.

```ts
import { buildMapDataXcLattice, solveXcGrid, suggestXcRoutes } from '@av/xc';
```

## Modules

- [polar.ts](src/polar.ts): wing polars (`pg-club`, `pg-sport`, `pg-comp`, `hang-glider`), MacCready inter-thermal airspeed, and crosswind-compensated ground speed.
- [solar-day.ts](src/solar-day.ts): 03:00 local solar day framing (`solarDayIndex`, `selectSolarDayFrames`, `selectSolarDateFrames`).
- [lattice.ts](src/lattice.ts): `XcLattice` construction from `map-data` pyramids (`buildMapDataXcLattice`), including each cell's climb, ceiling and hazards.
- [route-inputs.ts](src/route-inputs.ts): compact cell codec for the archived [route weather](../../docs/operations.md#xc-file).
- [airspace.ts](src/airspace.ts): OpenAIP tile decoder and ceiling index (`createXcAirspaceIndex`).
- [grid-solver.ts](src/grid-solver.ts) computes open reach with `solveXcOpenGrid` after applying airspace limits and the shared `1.5×` trim aloft-wind hard-veto ceiling (`isHardHazard`).
- [triangle-field.ts](src/triangle-field.ts) adds closed triangles to that pass in `solveXcGrid`. Both fields share the prepared lattice.
- [candidate-graph.ts](src/candidate-graph.ts): radially stratified high-energy land turnpoint extraction and pairwise geodesic tables.
- [leg-evaluator.ts](src/leg-evaluator.ts): Voronoi-DDA leg and launch-climb trajectory integrator with exact Leg-1 replay caching.
- [task-optimizer.ts](src/task-optimizer.ts): perimeter-sorted branch-and-bound optimizer (`suggestXcRoutes`) for `fai`, `flat`, `oar`, and `open` tasks.

Method and thresholds live in [science](../../docs/science.md#xc-reach).

```sh
pnpm test packages/xc
```
