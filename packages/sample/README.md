# `@av/sample`

An invented week for a real region of the Alps, for tests, screenshots and the
demo. It implements the interface of [`@av/feed`](../feed/README.md).

```ts
import { createSampleFeed } from '@av/sample';
import { sampleAssets } from '@av/sample/assets'; // Node

const feed = createSampleFeed({ assets: sampleAssets(), gaps: true });
```

`gaps` leaves out the data that no server supplies yet. `net` simulates a lost
connection, a late run, a slow or a failing server. `feed.invented` puts a label on
every screen. [scripts/fixtures/alps.ts](../../scripts/fixtures/alps.ts) sends
the same week through the batch, to test the live feed against the real API.

## Land

`assets/` covers 47–48° north and 11–12° east. It was made once from the tiles of
[maplibre/demotiles](https://github.com/maplibre/demotiles). One unit is 1/1024
of a degree of longitude, 73 m.

| File | Content | Source |
|---|---|---|
| `ground.png` | Mean height of 2 × 2 units in steps of 4 m: a grey picture with the high bytes above the low bytes | `terrain-tiles`, zoom 12 (AW3D30, © JAXA) |
| `map.json` | Lakes, rivers, roads, lifts and the border in tenths of a unit; names of places and summits | `tiles-omt`, zooms 12 and 13 (© OpenStreetMap) |
| `valley.json` | Grid of 64 × 95: the up-valley direction in half degrees, and the strength of the valley wind, 0 to 9 | Derived from the heights |
