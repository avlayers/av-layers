# `@av/feed`

Everything the web app asks of the outside, behind one interface.

```ts
import { createLiveFeed } from '@av/feed/live';

const feed = createLiveFeed({ api: 'http://localhost:8787' });
feed.subscribe(draw);
const week = feed.week(place, { model: null });
if (week.state === 'ready') week.value.at(Date.now());   // the air at this moment
```

A question returns at once with a [`Reading`](src/reading.ts): `ready` with a
value, `loading`, or `blank` with a reason. Ask again after each `subscribe`
call. The same question gives the same object until something new is known.

- [feed.ts](src/feed.ts): the questions. Heights are metres, speeds m/s, moments
  epoch milliseconds; `clock` turns them into the hours of a place.
- [gaps.ts](src/gaps.ts): what no server supplies yet. Serving one means
  taking its door out of `UNSERVED` in [live](src/live/index.ts).
- [live/asks.ts](src/live/asks.ts): loading, keeping, releasing, passing over.
- [live/air.ts](src/live/air.ts): one served column as an `Hour`.
  [live/maps](src/live/maps/index.ts): the tiles of a view as colours, winds,
  lines and hours. Only these know the names of the server's layers.
- [live/server.ts](src/live/server.ts): how much is asked for at once, and how
  much is held.
- [`@av/sample`](../sample/README.md) answers the same questions from an
  invented week.
