# `@av/client`

Reads forecasts from the [API](../../apps/api/README.md) for both web apps and the
[MCP server](../../apps/mcp/README.md).

```ts
import { ApiClient } from '@av/client';

const api = new ApiClient({ baseUrl: 'http://localhost:8787' });
const build = await api.latest('gfs'); // reads take this build, so a view stays on one run
const point = api.pointSeries(build, { lat: 40, lon: -100 });
try {
  const series = await point.load('day');
  console.log(series.frames.length);
} finally {
  point.dispose();
}
```

- `dispose()` a point series, controller or map source when its view closes, and
  `release()` a mosaic once it is no longer drawn.
- A later load supersedes one still running.
- `priority: 'background'` marks speculative reads. They yield to the reads a
  pilot waits for.
- Subpaths such as `@av/client/wind` and `@av/client/route/*` keep a bundle to
  what it uses. Both maps use the same [instrument exports](src/route/tasks.ts)
  and [site tile inventory](src/site-inventory.ts).

[`@av/contracts`](../contracts/README.md) owns the schemas,
[serving budgets](../../docs/serving-budgets.md#browser) the cache
and request limits.
