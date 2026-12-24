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
