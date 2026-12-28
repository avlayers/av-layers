# `@av/api`

Cloudflare Worker serving forecast catalogs, manifests, numeric map data, point
samples, profiles, transects, route packs, route estimates, launch and XC tiles,
launch history and ridge terrain from R2.

```sh
pnpm dev                          # local API (http://127.0.0.1:8787) + preview on synthetic fixture
pnpm --filter @av/api dev
pnpm test apps/api
pnpm test:integration apps/api
pnpm --filter @av/api build
```

`/docs` serves Swagger UI and `/openapi.json` serves the OpenAPI 3.1 spec. For a
real local forecast, see
[local development](../../docs/development.md#build-a-real-forecast).

No key. Any origin may send `GET` and `HEAD`; `If-None-Match` is the one custom
header a browser may add.

## Request flow

[ROUTES](src/routes.ts) sets each path, limiter and OpenAPI operation.
[Registration](src/index.ts) installs the limiters before the handlers.

1. `GET /v1/catalog`: list registered models and availability.
2. `GET /v1/models/:model/latest?expand=manifest`: fetch the current `buildId`,
   manifest and empty `templates` object.
3. Pin `buildId` for all build-scoped routes under
   `/v1/models/:model/runs/:buildId/...`.

```sh
api_base='https://windy-av-api-production.jdorrance.workers.dev'
forecast_model='icon-eu'

forecast_build=$(
  curl -fsS "$api_base/v1/models/$forecast_model/latest?expand=manifest" |
  jq -er '.manifest.buildId'
)

curl -fsS --get \
  "$api_base/v1/models/$forecast_model/runs/$forecast_build/sample" \
  --data-urlencode 'lat=40.4895' \
  --data-urlencode 'lon=44.6174' \
  --data-urlencode 'frame=all' \
  --data-urlencode 'layers=precip-rate,cloud-cover-total,cape-jkg' |
  jq .
```

## Endpoints

See the [generated route list](../../docs/reference.md#api-reference) and
[OpenAPI spec](../../docs/reference/openapi.json).

- **`/sample`** takes `lat` and `lon`. **`/samples`** takes `points=lat,lon;...`
  in order. Both default to the first frame and every layer. `/samples` takes up
  to 64 points. Keep points × frames × layers within
  `manifest.descriptors.maxSampleValues`. For one point,
  [`ApiClient.fieldSeries`](../../packages/client/README.md) pages long series.
- **`/profile`**: returns scalars, vertical levels, and `derived` soaring
  diagnostics for the nearest covered native cell (`cell`).
- **`/transect`** samples one frame's atmospheric columns along `points`.
- **`/route-pack` & `/route-packs`**: return route-grid blocks for one local day
  ([route-pack.ts](../../packages/contracts/src/route-pack.ts)).
- **`/data-layout`** and **`/data/:frame`** return JSON descriptors.
  **`/data/:frame/:kind/:tile`** and **`/data/:frame/pack`** return binary
  [map data](../../docs/data.md#numeric-wind-map-data).
- **`/series`** describes the optional [series copy](../../docs/operations.md#series-copy).
  **`/series/pack`** reads chunks across a window of frames.
- **`/launches/8/{x}/{y}`** returns a tile of the run's [launch file](../../docs/operations.md#launch-file).
- **`/xc/0/0/0`** and **`/xc/5/{x}/{y}`** return the overview and detail tiles of
  the run's [XC file](../../docs/operations.md#xc-file).
- **`/route-estimate`** suggests XC tasks around `lat`,`lon` for the local solar
  day of `time` ([xc-estimate.ts](src/xc-estimate.ts)).
- **`/v1/history/{model}/runs`** lists the runs of the last 30 UTC days whose
  launch file is kept, live builds included.
  `/{buildId}` returns a run's manifest and `/{buildId}/launches/8/{x}/{y}` its
  launch tiles.
- **`/v1/terrain/ridge/:build`** serves a terrain build's `/manifest` and
  `/:z/:x/:y` tiles independently of the forecast run.
- **`/provenance`**: returns the run frame index; `?frame=f001` selects one
  verified upstream receipt.

Caching, TTLs, memory limits, and `AV_REQUEST_METRICS` live in
[serving budgets](../../docs/serving-budgets.md). Retained builds keep their
published layer labels, attribution, and coverage description; the
[retained-writer corpus](../../tests/fixtures/retained-writers/README.md)
verifies backward compatibility before deploy.

## Errors

Errors return `application/problem+json` with `title` set to a stable code:

- `400` `invalid-parameter` / `invalid-query`: names the bad parameter in `detail`.
  `invalid-tile`: bad tile address.
- `404` `not-retained` (request the latest run), `launches-not-ready` /
  `xc-not-ready` (the run has no such file yet), `no-launches` / `no-xc` /
  `no-tile` (nothing in this tile), `outside-domain` (`/route-estimate` origin
  outside the model), `not-kept` (no such run in the history), `not-found`,
  `unknown-*`.
- `405` `method-not-allowed`: use `GET` or `HEAD`.
- `409` `product-unavailable` or `profile-unavailable` (absent from this build).
- `429` `rate-limit-exceeded` (`Retry-After: 10`), `sample-limit` (reduce selection).
- `503` `publication-unavailable`, `resource-limit`, `rate-limit-unavailable`
  (`Retry-After: 1`); `publication-invalid`, `publication-incomplete`,
  `coverage-unavailable` (stored data faults); `airspace-unavailable`
  (`/route-estimate` could not read airspace).
- `500` `internal-error`: Worker bug.

## Source layout

- [src/routes.ts](src/routes.ts): route table and parameter schemas.
- [src/index.ts](src/index.ts): Hono registration and Worker entry point; each
  route reader lives beside it in `src/`.
- [src/openapi.ts](src/openapi.ts): OpenAPI generator (`pnpm docs:generate`).
- [src/resources.ts](src/resources.ts): concurrency, memory, and cache limits.
- [wrangler.json](wrangler.json): bindings and environments (`--env staging` /
  `--env production`; top-level serves local dev and tests; see
  [operations](../../docs/operations.md#deploy-the-api-and-clients)).
