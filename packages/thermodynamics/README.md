# `@av/thermodynamics`

Dry-air thermodynamic conversions, saturation vapor pressure and mixing ratio,
virtual temperature and surface virtual heat flux, lifted condensation level
(LCL), and bulk Richardson boundary-layer depth.

## Usage

```ts
import { boltonLclHeightMetersAgl, dewpointFromTempAndRhC } from '@av/thermodynamics';

const temperatureC = 25;
const dewpointC = dewpointFromTempAndRhC(temperatureC, 50);
const condensationHeightAglM = boltonLclHeightMetersAgl(temperatureC, dewpointC);
```

Function names carry their units (`C`, `K`, `Hpa`, `MetersAgl`, `KgKg`,
`GPerKg`). Out-of-range inputs (such as nonpositive pressure or relative
humidity) return `NaN`. [`@av/thermodynamics/constants`](src/constants.ts)
exports the physical constants consumed by the solver and method descriptors.

`boltonLclHeightMetersAgl` returns parcel condensation height using Bolton's
temperature relation. Moisture conversions share the saturation constants;
`geometricWFromOmegaMps` converts Pa/s to upward-positive m/s using dry density.

See [science](../../docs/science.md).

```sh
pnpm test packages/thermodynamics
```
