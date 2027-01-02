# `@av/packs`

Downloads an area for use without signal, keeps it on the device, and answers requests for it.

```ts
import { createPacks } from '@av/packs/session';

const packs = createPacks({ api, origin: location.origin, airspaceTag, caches, fetch, locks: navigator.locks, settings, worker, off });
packs.subscribe(({ packs: areas, active, failed }) => draw(areas, active, failed));
await packs.add({ name: 'Annecy', bounds: [6, 45.6, 6.5, 46.1] });
```

| Import | Holds |
| --- | --- |
| `session` | The areas of the device and the one download that runs at a time |
| `worker` | `createHeldResponder`: answers of the service worker for runs the device holds |
| `store` | Database, caches, and which run the device serves |
| `parent`, `route`, `inventory` | What the stored areas cover: parent readings, route days, saved points |
| `cover`, `ids` | Boxes, their longest side (`MAX_SIDE_KM`), and names of areas |
| `reply` | Headers of the worker's answers, and the channel that announces a change |
| `sources` | Addresses of the map files, which the map and a pack share |
| `sizing` | What a download stores per chunk class and per point-forecast frame, which `pnpm pack:size` also reads, and `hasRoom` |
| `status`, `policy`, `places`, `keep` | What both apps decide alike: an area's status and list order, when areas update on their own, the places `sync` follows, the iOS tab warning |
| `browser`, `off` | The page's session environment, and the `/sw-off.json` switch |

## When an area is ready

Both clients use `packWhole` and the device's served runs. A download from before
the `verified` flag remains readable. Its next successful sync checks the hourly
chunks at every planned height, route blocks, points and map assets before
awarding the badge. A saved area and a standalone launch use the same checks.
Missing airspace listed by the release and holes in terrain within the box stop
the download. A sparse terrain response can stand for sea only when the stored
parent confirms the entire missing quadrant. Readers can follow the saved 204
back to that parent offline.

A route edit keeps the previous box, polyline and profiles while the worker
still serves that forecast. Both clients switch to the new line once its
required forecast data and map are stored. Coverage follows the active model.
Both clients use `routeProfiles` to choose up to
twelve locations for the route. When a profile is missing or too distant,
v2 can still show the local surface reading as approximate and leaves winds
aloft unknown.

Only a shortened forecast has a route day limit. Both clients omit the count
for a full download and show no route days once the earliest limit expires.

## Optional files

An area also keeps two kinds of optional files of each run, once the API has them: XC tiles (`xc`) and the launch tiles of the
area's launches (`launches`, fetched last, once the area is whole, for the launches its site tiles list inside its box, which for a route is the
route's bounding box). A run is whole without them; `pendingOptional`
marks what a later sync fetches. `syncLaunchPack`, for the launch page, fetches neither.

The app passes its own origin, airspace release and storage, and chooses when to download. `worker`
registers or removes its service worker, and `off` reads the switch that stops saved areas. [ADR 0006](../../docs/decisions/0006-service-worker.md) has the rules of the worker, and
[pack sizes](../../docs/research/offline-pack-sizing.md) the measurements behind the lanes and estimates.
