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

## Extend it

- **A method:** add its signature to `Feed`. The compiler asks for the rest.
- **A gap**, data that no server supplies yet: return the data where the live feed
  returns `unserved('…')`, and delete its `GapId`. The screens need no change.
