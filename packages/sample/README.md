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
every screen.

The land covers 47–48° north and 11–12° east. It was made once from the tiles of
[maplibre/demotiles](https://github.com/maplibre/demotiles): heights from AW3D30
(© JAXA), lakes, roads and names from OpenStreetMap.
