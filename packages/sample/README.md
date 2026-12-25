# `@av/sample`

An invented week over a real piece of the Alps, for tests, screenshots and the
demo page. It answers the questions of [`@av/feed`](../feed/README.md).

```ts
import { createSampleFeed } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';   // Node

const feed = createSampleFeed({ assets: sampleAssets(), gaps: true });
```

`gaps` leaves blank what no server supplies today; `net` plays a lost signal, a
late forecast or a broken server. `feed.invented` marks every screen that shows
it. [scripts/fixtures/alps.ts](../../scripts/fixtures/alps.ts) sends the same
week through the real batch, so the live feed can be tested against the real API.

## The land

`assets/` holds 47–48° north, 11–12° east, made once from the tiles of
[maplibre/demotiles](https://github.com/maplibre/demotiles). A unit is 1/1024 of
a degree of longitude, 73 m.

| File | Holds | From |
|---|---|---|
| `ground.png` | the mean height of every 2 × 2 units, in steps of 4 m; grey, the high bytes over the low bytes | `terrain-tiles`, zoom 12 (AW3D30, © JAXA) |
| `map.json` | lakes, rivers, roads, lifts and the border, as steps in tenths of a unit; names of places and summits | `tiles-omt`, zooms 12 and 13 (© OpenStreetMap) |
| `valley.json` | a grid of 64 × 95: the way up each valley in half degrees, and how strongly it breathes, 0 to 9 | the heights: where they change least within 2.5 km |
