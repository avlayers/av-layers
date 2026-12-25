# `@av/pilot`

What the air means for one pilot at one place: the call, the glide, the route.

```ts
import { call, facts, PILOTS } from '@av/pilot';

const { verdict, reason, soft } = call(facts(hour, spot), spot, PILOTS.local);
// 'ok' | 'care' | 'no' | 'unknown'
```

[call/](src/call/index.ts) is the only judge: marks on the map, lists, the week
and every shared picture ask it. Each check answers for itself, a failed one
beats everything good, and a number nobody knows never reads as fine (`unknown`,
or `soft`).

- [spot.ts](src/spot.ts): a place with its height, slope and winds, from the
  catalogue or from the ground alone.
- [glide.ts](src/glide.ts), [gliding.ts](src/gliding.ts): the reach of a wing
  over real ground in real wind.
- [route/](src/route/index.ts): a route flown in time, stretch by stretch, with
  the checks of the call.
  [tasks.ts](src/tasks.ts): the files instruments read.
- [homes.ts](src/homes.ts): where a first visit opens, by time zone.
- [geo.ts](src/geo.ts): world units, 1/1024° of longitude on a Mercator map.
- [units.ts](src/units.ts): the only place that turns SI into words.
