# `@av/client`

Browser client for pinned forecast builds, numeric map data, wind fields, and
point time series.

```ts
import { ApiClient } from '@av/client';

const api = new ApiClient({ baseUrl: 'http://localhost:8787' });
const build = await api.latest('gfs');
const point = api.pointSeries(build, { lat: 40, lon: -100 });
const series = await point.load('day');
point.dispose();
```

[`@av/contracts`](../contracts/README.md) owns wire schemas and model
descriptors. [`@av/windgram`](../windgram/README.md) owns point presentation.

## Entry points

- [`@av/client`](src/index.ts): `ApiClient`, raster transport, frame matching,
  tile URLs, `LiftMapSource`, `assessHour`, and `PointSeriesController`.
- [`@av/client/wind`](src/client-wind.ts): bounded wind viewport loader for
  Surface, AGL, MSL, and Top-of-lift vectors. Call `dispose()` when its view
  closes.

## Key behaviors

- **Hour assessment** ([client-assessment.ts](src/client-assessment.ts)):
  `assessHour(frame, build)` normalizes one sampled hour into status, stars,
  limiting factor, hazards (storm first), advisories, and missing checks.
- **Lift map mosaics** ([client-lift-map.ts](src/client-lift-map.ts)):
  `LiftMapSource` loads fine or `lift-{stride}` chunks through the shared cache,
  scheduler, and preparation budget so each cell stays at most 2 screen pixels
  and each fetch stays within 1 MiB. Call `release()` on unused mosaics;
  `unsupported(buildId)` reports unreadable builds.
- **Interactive wind grids** ([client-wind.ts](src/client-wind.ts)):
  `prepareAsync(height, { signal })` yields between row batches and cancels on
  superseding loads or disposal. `prepare(height)` returns cached grids
  synchronously. `trimHeights(activeHeight)` reclaims inactive heights under
  memory pressure; `retain()` holds a grid charged until released.
- **Auto model selection**: ranks models by match tier (center coverage, then
  camera viewport overlap >= 15% via `boundsOverlapFraction`, then GFS) and
  native grid spacing. Center candidates require `locateSampleCell` to hit a
  `valid` or `no-usable-lift` cell; out-of-range timestamps clamp via
  `selectHostFrame`. Globe views (`isGlobeView`: zoom <= 2 or longitude span
  >= 180°) and requests without a finite location select GFS directly when
  available. The coverage seam follows the displayed layer's cell-center edge,
  or coverage parallels when longitude wraps.
- **Point series & paging** ([client-point.ts](src/client-point.ts),
  [point-series-controller.ts](src/point-series-controller.ts)): point routes
  default to the first frame and page frames within
  [serving budgets](../../docs/serving-budgets.md). Samples and profiles fetch
  independently and merge by frame ID; day views use the map frame prefix.
  `PointSeriesController` caches the three most recent loaders for the active
  build and drops them on `dispose()`.
- **Request priority & metrics**: `RequestOptions.priority: 'background'` sends
  speculative JSON at low priority outside the foreground reserve and cancels
  bodies that exceed the parsing budget before download. `ApiClient.onMetric`
  reports retries and JSON timing for the health probe. The
  [browser bundle check](../../tests/browser-client-bundle.integration.test.ts)
  bounds `ApiClient` size with runtime validation.

```sh
pnpm test packages/client
```
