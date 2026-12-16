# `@av/api`

Cloudflare Worker serving forecast catalogs, manifests, numeric map data, point
samples, profiles, route packs, and legacy WebP tiles from R2.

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

## Request flow

1. `GET /v1/catalog`: list registered models and availability.
2. `GET /v1/models/:model/latest?expand=manifest`: fetch the current `buildId`,
   manifest, and URL templates.
3. Pin `buildId` for all build-scoped routes under
   `/v1/models/:model/runs/:buildId/...` (or `/tiles/:model/:buildId/...` on
   retained raster builds).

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
  --data-urlencode 'layers=precip-rate,cloud-cover-total,cloud-cover-low,cape-jkg' |
  jq .
```

## Endpoints

Full schemas, limits, and query parameters live in the
[OpenAPI spec](../../docs/reference/openapi.json).

- **`/sample` & `/samples`**: evaluate coordinates (`points=lat,lon;...` in
  order; defaults to the first frame). Page long series with
  `ApiClient.fieldSeries`.
- **`/profile`**: returns scalars, vertical levels, and `derived` soaring
  diagnostics for the nearest covered native cell (`cell`).
- **`/route-pack` & `/route-packs`**: return route-grid blocks for one local day
  ([route-pack.ts](../../packages/contracts/src/route-pack.ts)).
- **`/data-layout`, `/data/:frame`, `/data/:frame/:kind/:tile`**: serve binary
  numeric map-data descriptors and chunks ([data guide](../../docs/data.md#numeric-wind-map-data)).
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
- `429` `rate-limit-exceeded` (`Retry-After: 10`), `sample-limit` (reduce selection).
- `503` `publication-unavailable`, `resource-limit`, `rate-limit-unavailable`
  (`Retry-After: 1`); `publication-invalid`, `publication-incomplete`,
  `coverage-unavailable` (stored data faults).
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
