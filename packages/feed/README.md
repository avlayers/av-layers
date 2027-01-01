# `@av/feed`

The data of the web app behind one interface: forecasts, map layers, launches,
terrain and airspace.

```ts
import { createLiveFeed } from '@av/feed/live';

const feed = createLiveFeed({ api: 'http://localhost:8787', airspace: 'airspace-2026-12-14-1' });
feed.subscribe(draw);
const week = feed.week(place, { model: null });
if (week.state === 'ready') week.value.at(Date.now()); // the air at this moment
```

Every method answers at once with a `Reading`: `ready` with a value, `loading`, or
`blank` with a reason. Ask again after each notification. The same question
returns the same object until its data change.

Call `beginDraw()` before and `endDraw()` after every draw of the page, and read
everything the page shows in between. The feed cancels requests that a draw did
not read, and moves to a newer run once the data on screen have loaded from it.

Heights are in m, speeds in m/s and times in epoch ms. `clock` converts times to
the hours of a place.

[`@av/sample`](../sample/README.md) answers the same questions with invented data.

## Offline areas

`areas()` loads the engine, [`@av/packs`](../packs/README.md), on its first read, so a page
that never opens them runs none of its code. Pass `offline`, the app's part: the worker, its
settings, the link, the saved places and the hold on reloads. With `tracksAreas` true, the engine
also starts after the first forecast and when the app retries. It then keeps the areas of starred
launches and the kept route and looks for new runs, with the rules of v1's
[`pack-wiring.ts`](../../apps/preview/src/app/pack-wiring.ts). The engine downloads only while no
answer that the last draw read still loads. Without `offline`, `areas()` reads `unserved('areas')`
and `savesAreas` is false.

## Extend it

- **A method:** add its signature to `Feed`. The compiler asks for the rest.
- **A gap**, data that no server supplies yet: return the data where the live feed
  returns `unserved('…')`, and delete its `GapId`. The screens need no change.
