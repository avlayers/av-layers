# `@av/pilot`

Compares the air with the limits of a pilot: calls, glides and routes.

```ts
import { call, DEFAULT_LIMITS, facts } from '@av/pilot';

const { verdict, reason, soft } = call(facts(hour, spot), spot, DEFAULT_LIMITS);
// verdict: 'ok' | 'care' | 'no' | 'unknown'
```

[call/](src/call/index.ts) makes every call in the app: marks, lists, the time
bar, glides, routes and shared pictures. The worst check decides. Without a
forecast a call is `unknown`; `soft` means that one check had no data.

- [limits.ts](src/limits.ts): the default limits and wing, and the range of each
  setting.
- [spot.ts](src/spot.ts): height, slope and wind directions of a place, from the
  list of launches or from the terrain.
- [glide/](src/glide/index.ts): the range of a wing over terrain in wind, and
  the path to a goal.
- [route/](src/route/index.ts): flight time and checks along a route, stretch by
  stretch.
- [airspace.ts](src/airspace.ts): limits of a zone above the ground or the sea.
- [tasks.ts](src/tasks.ts): route files and codes for flight instruments.
- [homes.ts](src/homes.ts): the first view of the map by time zone.
- [geo.ts](src/geo.ts): world units, 1/1024° of longitude on a Mercator map.
- [units.ts](src/units.ts): converts SI values to text, and
  [quantities.ts](src/quantities.ts) those in the texts of the guide.

## Add a check

1. Add its reasons, in the order of their priority, to
   [call/reasons.ts](src/call/reasons.ts).
2. Write the check in `call/`. It returns a verdict, the reason, and the value
   that decided.
3. Add it to `CHECKS` in [call/checks.ts](src/call/checks.ts), at launch and in
   the air. Glides and routes use the same table.
4. The compiler then asks for its row in the
   [meteogram](../../apps/web/src/launch/meteogram/index.ts).
