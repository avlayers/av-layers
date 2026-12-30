# `@av/soaring`

Solves one column of air: thermal depth and strength, usable lift, clouds,
convergence and stars.

```ts
import { deriveLift, type ColumnInput } from '@av/soaring';

const column: ColumnInput = {
  terrainM: 500,
  surfaceTemperatureC: 25,
  surfacePressureHpa: 950,
  humidity: { specificHumidityKgKg: 0.007 },
  sensibleHeatFluxWm2: 100, // positive upward
  latentHeatFluxWm2: 20,
  levels: [ // m MSL, ascending
    { heightM: 700, temperatureC: 22.85 },
    { heightM: 1300, temperatureC: 16.95 },
    { heightM: 1900, temperatureC: 11.25 }
  ]
};

const lift = deriveLift(column, column.levels.length); // reads that many levels
if (lift.status === 'valid') {
  console.log(lift.usableDepthM); // m above ground
}
```

`status` is `no-lift` when the usable depth is zero, and `unavailable`, with every
number `null`, when an input is missing or invalid.

`deriveNativeColumnDiagnostics` and `deriveSoaringViews` add cloud base, winds,
shear and cloud regime from the model's own levels. A missing input leaves the
values that need it `null`.

[Science](../../docs/science.md#lift-depth-and-usable-top) owns the equations and
thresholds.
