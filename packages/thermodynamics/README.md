# `@av/thermodynamics`

Conversions for moist air: humidity, virtual temperature, condensation level,
vertical motion and boundary-layer depth.

```ts
import { boltonLclHeightMetersAgl, dewpointFromTempAndRhC } from '@av/thermodynamics';

const temperatureC = 25;
const dewpointC = dewpointFromTempAndRhC(temperatureC, 50);
const condensationHeightAglM = boltonLclHeightMetersAgl(temperatureC, dewpointC);
```

Function names carry their units. Most return `NaN` for an input out of range, such
as a pressure of zero.
