# `@av/feed`

Everything the web app asks of the outside, behind one interface.

```ts
import { createLiveFeed } from '@av/feed/live';

const feed = createLiveFeed({ api: 'http://localhost:8787' });
feed.subscribe(draw);
const week = feed.week(place, { model: null });
if (week.state === 'ready') week.value.at(37);   // the hour at 13:00 tomorrow
```

A question returns at once with a [`Reading`](src/reading.ts): `ready` with a
value, `loading`, or `blank` with a reason. Ask again after each `subscribe`
call. The same question gives the same object until something new is known.

- [feed.ts](src/feed.ts): the questions. Heights are metres, speeds m/s, hours
  count from the midnight that began today at the place.
- [gaps.ts](src/gaps.ts): what no server supplies yet. Serving one means
  replacing its `unserved('…')` in [live](src/live/index.ts).
- [live/asks.ts](src/live/asks.ts): loading, keeping, releasing, passing over.
- [live/air.ts](src/live/air.ts): the only file that knows the server's names.
- [`@av/sample`](../sample/README.md) answers the same questions from an
  invented week.
