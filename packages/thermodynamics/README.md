# `@av/thermodynamics`

Dry-air thermodynamic conversions, saturation vapor pressure and mixing ratio,
virtual temperature and surface virtual heat flux, lifted condensation level
(LCL), and bulk Richardson boundary-layer depth.

```ts
import { boltonLclHeightMetersAgl, dewpointFromTempAndRhC } from '@av/thermodynamics';

const temperatureC = 25;
const dewpointC = dewpointFromTempAndRhC(temperatureC, 50);
const condensationHeightAglM = boltonLclHeightMetersAgl(temperatureC, dewpointC);
```

Function names carry their units (`C`, `K`, `Hpa`, `MetersAgl`, `KgKg`,
`GPerKg`). Out-of-range inputs (nonpositive pressure or relative humidity)
return `NaN`.

## Entry points

- [`@av/thermodynamics`](src/index.ts): moisture conversions, Bolton LCL
  (`boltonLclHeightMetersAgl`), `geometricWFromOmegaMps` (Pa/s to upward m/s via
  hydrostatic density, moist when given specific humidity) and its inverse
  `omegaFromGeometricWPaS`, and bulk Richardson depth.
- [`@av/thermodynamics/constants`](src/constants.ts): physical constants shared
  by the solver and method descriptors.

See [science](../../docs/science.md).

```sh
pnpm test packages/thermodynamics
```
