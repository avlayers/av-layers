# `@av/client`

Fetch pinned whole-domain forecasts and manage tile and point requests for browser clients.

```ts
import { ApiClient } from '@av/client';

const api = new ApiClient({ baseUrl: 'http://localhost:8787' });
const build = await api.latest('gfs');
const point = api.pointSeries(build, { lat: 40, lon: -100 });
const series = await point.load('day');
point.dispose();
```

[`@av/contracts`](../contracts/README.md) owns the wire schemas and model
descriptors. [`@av/windgram`](../windgram/README.md) owns point presentation.

## Entry points

- [`@av/client`](src/index.ts) provides the API client, raster transport, frame
  matching, tile URLs, and sample formatting.
- [`@av/client/wind`](src/client-wind.ts) loads one bounded wind viewport and
  samples Surface, AGL or Top-of-lift vectors. Dispose it when its view closes.

`assessHour(frame, build)` (from [`@av/client`](src/client-assessment.ts)) reads
one sampled hour into the record every hazard view projects: status, stars,
limit, hazards (storm first), advisories and missing checks; `uncheckedText(hour)`
names the missing checks for the `unchecked` glyph's tooltip.

[`@av/client/edge`](src/client-edge.ts) says whether a point's storm search
reaches its grid's edge, and on a WRF nest whether its check model's own point
does ([grid edge](../../docs/science.md#grid-edge)). Load it lazily: it inlines
the nests' coverage masks.

`LiftMapSource` (from [`@av/client`](src/client-lift-map.ts)) loads one view of
stored MSL and AGL lift as a mosaic: fine cells or a `lift-{stride}` pyramid
level, chosen so a cell is at most two screen pixels and the fetched set stays
within 1 MiB. It reads through the shared wind cache, request scheduler and
preparation budget; call
`release()` on each mosaic when it is no longer drawn. `unsupported(buildId)`
reports builds whose map-data it cannot read.

Use `await source.prepareAsync(height, { signal })` for interactive wind grids.
It yields between short row batches and releases unfinished work on cancellation,
another preparation, a new load or disposal. `prepare(height)` shares the same
sampling algorithm and returns cached grids synchronously. Under memory pressure,
`trimHeights(activeHeight)` reclaims historical grids and samplers while preserving
the active height. A grid retained with `retain()` stays charged until its caller
releases it.

The coverage seam follows the cell-center edge of the displayed layer grid, or the coverage parallels when that grid wraps longitude. Auto ranks models by match tier (center coverage, then camera viewport coverage of at least 15% via `boundsOverlapFraction`, then the default global model) and native spacing, keeping a center candidate when `locateSampleCell` hits that grid and the sample is `valid` or `no-usable-lift`, or falling back to the finest viewport-covering model when the center is `outside-domain`. When a requested timestamp falls outside all candidates' windows and viewport bounds are provided, Auto clamps to the nearest frame via `selectHostFrame`. `isGlobeView` is zoom 2 or lower, or a longitude span of at least 180°. A globe view, or a request without a finite location, pins GFS when that build is unexpired and covers the view and time without a point sample.

Point requests default to the first published frame. Select frame pages for complete
timelines within the [serving budgets](../../docs/serving-budgets.md).
The [point series loader](src/client-point.ts) fetches samples and profiles
independently and merges them by frame ID. If the selected frame has map lift,
progress waits for its sample request to settle. Progress reports outstanding
requests separately from the frame count. The day view uses the rendered map
frame prefix.
[`PointSeriesController`](src/point-series-controller.ts) owns the open point,
selected hour and current request for each map. Closing a point keeps its loader
among the three most recent for the same build, so reopening it reuses fetched pages;
`dispose()` drops them all.
`RequestOptions.priority` marks speculative JSON as `background`: the scheduler sends it
as a low-priority fetch, it cannot use the foreground reserve, and a background body whose
declared size the budget cannot hold through parsing is cancelled before download.
The [browser bundle check](../../tests/browser-client-bundle.integration.test.ts) measures `ApiClient`
with runtime response validation.
The health probe uses `ApiClient.onMetric` to count retries and time JSON reads.

```sh
pnpm test packages/client
```
