# `@av/solar`

Sun position, sunrise and sunset, and daylight tests for whole grids.

```ts
import { solarPosition } from '@av/solar';

const position = solarPosition(40.7128, -74.006, Date.parse('2026-06-21T16:00:00Z'));
console.log(position.elevationDeg, position.azimuthDeg, position.isDaylight);
```

Coordinates and angles are in degrees, longitude positive east. Times are UTC
milliseconds.
