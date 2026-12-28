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

Every method returns a [`Reading`](src/reading.ts) at once: `ready` with a
value, `loading`, or `blank` with a reason. Call it again after each
notification. It returns the same object until the data change.

Call `beginDraw()` before and `endDraw()` after every draw of the page. The feed
loads what a draw has read from a newer run before it uses that run. `endDraw()`
cancels requests that the draw has not read. So read data in every draw, not only in a timer.

- [feed.ts](src/feed.ts): the interface. Heights are in m, speeds in m/s, times
  in epoch ms. `clock` converts them to the hours of a place.
- [gaps.ts](src/gaps.ts): data that no server supplies yet.
- [live/requests.ts](src/live/requests.ts): loads, caches, repeats and releases
  requests.
- [live/server.ts](src/live/server.ts): limits for parallel requests and memory.
- [live/air.ts](src/live/air.ts): converts a profile of the API to an `Hour`.
- [live/launches.ts](src/live/launches.ts): one hour at the launches of a view. A
  few are read like their pages, many from the launch files of the run
  ([launchfiles.ts](src/live/launchfiles.ts)) or else from the tiles of the map.
- [live/maps/](src/live/maps/index.ts): map layers, wind, contours and hours from
  tiles.
- [live/xc/](src/live/xc/index.ts): XC reach tiles and suggested XC tasks. Loads on
  first use.
- [`@av/sample`](../sample/README.md) implements the same interface with invented
  data.

## Add a method

Add its signature to [feed.ts](src/feed.ts). The compiler asks for the rest: the
live feed, the waiting one, the sample, and [test/same.ts](test/same.ts), which
expects the same object from two calls.

## Serve a gap

Return the data where `live/` returns `unserved('…')` with its name, and delete the
name in `gaps.ts`. A method without any data has its row in `UNSERVED`
([live/index.ts](src/live/index.ts)). The screens need no change.
