# API

Cloudflare Worker serving forecast catalogs, manifests, WebP map tiles, and
point samples from R2.

Start the local API and preview map with synthetic data after
[root setup](../../README.md#quick-start):

```sh
pnpm dev
```

The API listens on `http://127.0.0.1:8787` (`/docs` for Swagger UI,
`/openapi.json` for the OpenAPI 3.1 spec). To serve a real forecast locally, see
[development](../../docs/development.md#build-a-real-forecast).

Worker-only commands:

```sh
pnpm --filter @av/api dev
pnpm test apps/api
pnpm test:integration apps/api
pnpm --filter @av/api build
```

## Request flow

1. `GET /v1/catalog`: list registered models and their availability.
2. `GET /v1/models/:model/latest?expand=manifest`: fetch the current `buildId`,
   manifest, and tile URL templates.
3. Pin `buildId` for subsequent `GET /tiles/:model/:buildId/:layer/:frame/:z/:x/:y.webp`
   and `GET /v1/models/:model/runs/:buildId/sample` requests.

`/samples?points=lat,lon;lat,lon` batches coordinates in request order.
`/route-pack?block=x,y&day=n` returns the route planner's layers for one
16 × 16 block of route grid cells over one local day of frames; the grid, days and layout live in
[route-pack.ts](../../packages/contracts/src/route-pack.ts).
`/profile?lat=...&lon=...` returns scalars, vertical levels, and derived
diagnostics for the native grid cell identified by `cell`. `frame` selects
times and `layers` selects returned scalar channels while `derived` retains the
cell's complete soaring diagnostics. See [sampling and profiles](../../docs/data.md#time-and-retention).
Point routes default to the first frame. For complete timelines, page the
frames or use `frame=all` with a layer subset that fits the value budget.

```bash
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
  --data-urlencode 'layers=precip-rate,cloud-cover-total,cloud-cover-low,cape-jkg' |
  jq .
```

`maxSampleValues` is 256 point × frame × field values, so four fields with
`frame=all` fit builds of up to 64 frames. A longer frame list needs
`ApiClient.fieldSeries`, which pages the manifest frame order inside that
budget. Layer descriptors carry each model's `definition`; sample values stay
the number and status. Resolve one build, then keep that `buildId` for the
series.
A retained build keeps the layer labels, attribution and coverage description
it was published with; editing those in config leaves it readable. Earlier
methods retain their published descriptors.
The [retained-writer corpus](../../tests/fixtures/retained-writers/README.md)
checks prior manifest, point, profile, tile and route-pack bytes before deployment.
See the [OpenAPI spec](../../docs/reference/openapi.json) for limits and schemas.

`/provenance` serves the run frame index; `?frame=f001` selects a verified
source receipt from that run.

Latest and retained-run freshness describe the rendered map prefix. Catalog,
latest and retained-run lists use short edge caching within the
[pointer freshness budget](../../docs/serving-budgets.md); browsers revalidate.
Build-specific responses cache through their expiry bound. Discovery responses
carry an ETag of their body. Health and error responses use `no-store`.

Workers Cache serves successful tile, numeric-data (layout, frame descriptor,
chunk, frame pack), series, series pack, route-pack and route-packs responses
before the Worker executes. Misses validate the retained build and read bounded archive
ranges. Metadata and point routes keep their request checks.

Version-5 manifests bind each layer to its native or fine surface. The scalar
reader reads `frame-group-block-shards-v1` packs. Profiles are available on builds
that publish them. See [data](../../docs/data.md) for units and status flags.

Set `AV_REQUEST_METRICS=true` to log requests with route, status, publication
identity and R2 counters. [Serving budgets](../../docs/serving-budgets.md)
defines the cache and read limits.

## Errors

Errors are `application/problem+json` with `title` set to a stable code:

- 400 `invalid-parameter` and `invalid-query` name the parameter in `detail`.
- 429 `rate-limit-exceeded` carries `Retry-After: 10`; `sample-limit` means a
  smaller selection.
- 503 `publication-unavailable` (storage), `resource-limit` and
  `rate-limit-unavailable` carry `Retry-After: 1`. `publication-invalid`,
  `publication-incomplete` and `coverage-unavailable` describe stored data.
- 500 `internal-error` is a Worker bug.

## Source layout

[src/routes.ts](src/routes.ts) lists the routes and their parameters;
[src/index.ts](src/index.ts) registers them on Hono and holds the Worker entry
point; each route's reader is one file beside it in `src/`.
[src/openapi.ts](src/openapi.ts) builds the OpenAPI document that
`pnpm docs:generate` writes.
[resources.ts](src/resources.ts) owns concurrency, memory and cache limits.
[wrangler.json](wrangler.json) holds bindings and environment settings. Deploy
with `--env staging` or `--env production`; the top-level Worker serves local
development and tests.

See [operations](../../docs/operations.md) and
[serving budgets](../../docs/serving-budgets.md).
