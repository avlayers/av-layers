# `@av/soaring`

Calculates dry convective boundary-layer depth, Deardorff thermal velocity
($w_*$), usable lift depth, convergence, cloud regimes, and star ratings for
single atmospheric columns.

```ts
import { deriveLift, type ColumnInput } from '@av/soaring';

const column: ColumnInput = {
  terrainM: 500,
  surfaceTemperatureC: 25,
  surfacePressureHpa: 950,
  humidity: { specificHumidityKgKg: 0.007 },
  sensibleHeatFluxWm2: 100,
  latentHeatFluxWm2: 20,
  levels: [
    { heightM: 700, temperatureC: 22.85 },
    { heightM: 1300, temperatureC: 16.95 },
    { heightM: 1900, temperatureC: 11.25 }
  ]
};

const lift = deriveLift(column, column.levels.length);
if (lift.status === 'valid') {
  console.log(lift.usableDepthM); // metres AGL
}
```

## Entry points

- [`@av/soaring`](src/index.ts): fine/native column calculations, convergence,
  star ratings, and point views.
- [`@av/soaring/velocity`](src/velocity.ts): Lenschow updraft profile,
  `usableLiftDepthM`, and sink-rate constants.
- [`@av/soaring/parameters`](src/parameters.ts): default solver and star-rating
  parameters.

## Column solvers

- **`deriveLift(input, count)`** ([column.ts](src/column.ts)): expects `°C`,
  `hPa`, upward-positive `W/m²`, and ascending `m` MSL `levels` (reads the first
  `count` entries). Optional `surfaceEnvironmentTemperatureC` anchors the
  environment at `terrainM`. Returns `{ status, depthM, thermalVelocityMps,
  usableDepthM, branch }`:
  - `valid`: `usableDepthM > 0` at `SINK_RATE_MPS` (1.2 m/s).
  - `no-lift`: `usableDepthM === 0`.
  - `unavailable`: missing or invalid inputs; numeric fields are `null`.
- **`ReconstructedProfileWorkspace`** ([column.ts](src/column.ts)): validates
  native donor levels and merges their temperature profiles within the supplied
  below-ground height bound. Call `reset()` to clear the donor cache before a
  new reconstruction.
- **`deriveNativeColumnDiagnostics(input, count)`** ([native.ts](src/native.ts)):
  computes dry depth and positive $w_*$ (including below the map sink threshold),
  surface and mixed-layer LCL, and height-integrated boundary-layer winds from
  model ground (with the 10 m vector anchored at ground). Missing moisture or
  wind inside an integration layer yields `null`; `daylight: false` skips
  convection while retaining LCL and model-PBL integrals.
- **`deriveSoaringViews`** & helpers: compute 1.0/1.143 m/s ceilings, cloud
  regimes, scalar wind, vector shear, and buoyancy/shear ratio from native
  inputs (`nativeColumnCloudDiagnostics`, `nativeColumnWindAtHeight`,
  `nativeColumnHumidityAtHeight`, `deriveCloudRegime`). Missing inputs yield
  `null`; overdevelopment requires relative humidity at the thermal top.

Equations and thresholds live in
[science](../../docs/science.md#lift-depth-and-usable-top).

```sh
pnpm test packages/soaring
```
