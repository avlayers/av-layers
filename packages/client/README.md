# `@av/client`

Forecast client for [preview](../../apps/preview/README.md),
[web](../feed/README.md) and
[MCP Worker](../../apps/mcp/README.md).

```ts
import { ApiClient } from '@av/client';

const api = new ApiClient({ baseUrl: 'http://localhost:8787' });
const build = await api.latest('gfs');
const point = api.pointSeries(build, { lat: 40, lon: -100 });
try {
  const series = await point.load('day');
  console.log(series.frames.length);
} finally {
  point.dispose();
}
```

[`@av/contracts`](../contracts/README.md) owns wire schemas and model
descriptors. [`@av/windgram`](../windgram/README.md) owns point presentation.

## Entry points

- [`@av/client`](src/index.ts): `ApiClient`, frame matching, `LiftMapSource`,
  `FieldMapSource`, `assessHour` and `PointSeriesController`.
- [`@av/client/sites`](src/client-sites.ts) decodes and matches named launches
  and towns from the [generated catalogue](src/site-version.ts).
- [`@av/client/wind`](src/client-wind.ts): bounded wind viewport loader for
  Surface, AGL, MSL, and Top-of-lift vectors. Call `dispose()` when its view
  closes.
- [`@av/client/xc`](src/client-xc.ts) reads XC fields and requests route
  estimates. Route loads the wing picker and estimate reader together.
- [`@av/client/xc-sample`](src/xc-sample.ts) prepares decoded XC tiles (once-per-decode
  legacy night-flag cleanup) and evaluates hourly and Day-peak XC samples
  (sustained hazard reduction and missingness) without pulling XC into the root entry.
- `@av/client/route/*` splits the route method by task so a caller loads only
  the parts it uses.
  [`model`](src/route/model.ts) (samples, arrival times, frame support,
  encoding), [`reading`](src/route/reading.ts) (conditions, the wind triangle,
  crux, verdict), [`hazards`](src/route/hazards.ts) (cells crossed),
  [`forecast`](src/route/forecast.ts) (route pack cache),
  [`hours`](src/route/hours.ts) (one departure flown and scored),
  [`sensitivity`](src/route/sensitivity.ts) (later start, slower wing), and
  [`parent`](src/route/parent.ts) (the forcing model's check, for nested runs).
  The caller passes the ground line.
- Narrow subpaths:
  [`timezone`](src/client-timezone.ts) (site time zones),
  [`series`](src/client-wind-series.ts) (wind series warming),
  [`rollback`](src/client-rollback.ts) (withdrawn and restored runs),
  [`retry`](src/client-retry.ts) (`Retry-After` delay),
  [`launch-fit`](src/client-launch-fit.ts) (a launch's facing against the wind),
  [`pack-plan`](src/client-pack-plan.ts) (offline pack tiles and spans),
  [`contours`](src/client-contours.ts) (contour lines of a grid),
  [`convergence-lines`](src/client-convergence-lines.ts) (Convergence line
  tracer),
  [`site-squares`](src/site-squares.ts) (z6 tiles that have launches),
  [`terrain`](src/terrain.ts) (browser Terrarium tile validation and height
  decoding), and
  [`transect`](src/client-transect.ts) (atmospheric transect reader).

## Key behaviors

- **Hour assessment** ([client-assessment.ts](src/client-assessment.ts)):
  `assessHour(frame, build)` normalizes one sampled hour into status, stars,
  limiting factor, hazards (storm first), cautions, advisories, and missing
  checks.
- **Lift map mosaics** ([client-lift-map.ts](src/client-lift-map.ts)):
  `LiftMapSource` loads fine or `lift-{stride}` chunks through the shared cache,
  scheduler, and preparation budget. Call
  `release()` on unused mosaics; `unsupported(buildId)` reports unreadable
  builds.
- **Interactive wind grids** ([client-wind.ts](src/client-wind.ts)):
  `prepareAsync(height, { signal })` yields between row batches and cancels on
  superseding loads or disposal. `prepare(height)` returns cached grids
  synchronously. `trimHeights(activeHeight)` reclaims inactive heights under
  pressure; `retain()` keeps a grid charged until released. Top of lift
  (`'lift'`) reads surface wind where there is no lift, flagged `surface: true`
  on `sample()`; an overview holds the surface height with it.
- **Auto model selection** ([client-auto.ts](src/client-auto.ts)):
  `resolveAutoBuild` ranks runs by coverage, freshness and grid spacing,
  favouring GFS for globe views. It probes the selected Field or Lift at the
  center. Hazard and skipped convergence cells still establish coverage.
  A viewport can fall back to an overlapping grid or clamp an out-of-range
  time. A point alone requires a run spanning the requested time.
  [WRF replay](../../docs/research/auto-wrf.md) compares age and lead cutoffs.
- **Point series & paging** ([client-point.ts](src/client-point.ts),
  [point-series-controller.ts](src/point-series-controller.ts)): point routes
  default to the first frame and page within
  [serving budgets](../../docs/serving-budgets.md). Samples and profiles fetch
  independently and merge by frame ID; day views use the map frame prefix.
  `PointSeriesController` keeps up to three closed loaders for the current
  build. Changing builds or calling `dispose()` releases them.
- **Request priority & metrics**: `RequestOptions.priority: 'background'` sends
  speculative JSON at low priority outside the foreground reserve. With a
  preparation budget, a declared body too large to parse is cancelled before
  reading. `ApiClientOptions.onMetric` reports attempts, outcome and elapsed
  time. The
  [browser bundle check](../../tests/browser-client-bundle.integration.test.ts)
  bounds `ApiClient` size with runtime validation.

```sh
pnpm test packages/client
```
