# `@av/api`

Serves forecasts, launches, XC reach and ridge terrain from R2.

```sh
pnpm dev    # this API and the map on a synthetic forecast
```

It needs no key. Any site may `GET` it from a browser, with `If-None-Match` as the
one custom header.

## Read a forecast

Ask a model for its latest build, then read everything from that build. A build
stays the same until it expires, while `latest` moves on.

```sh
api_base='https://api.windmark.app'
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

`/docs` lists every route and lets you try it.

- **`/sample`** (one point) and **`/samples`** (several) give the first frame and
  every layer unless `frame` and `layers` say otherwise. Keep points × frames ×
  layers within `descriptors.maxSampleValues` of the manifest.
- **`/profile`** gives the air above the nearest covered cell of the model, and
  names that cell in `cell`. Set `terrain=model` to skip the fine terrain read
  for `derived.belowGroundBridgeExceeded`. All other fields stay the same.
- **`/transect`** cuts through the air along `points` at one frame.
- **`/provenance`** names the upstream files behind a build or a frame.
- **`/launch-hours/{sites}/{frame}/{x}/{y}`** gives launch marks their exact cell profiles and
  launch samples for one z8 tile. Read individual points for missing launches or tiles.
- **`/launches`**, **`/xc`** and **`/series`** are written after the build goes
  live and answer 404 until then.

[Data](../../docs/data.md) explains the values, units, missing cells and binary map
data, [serving budgets](../../docs/serving-budgets.md) the limits and caches.

## Errors

Errors are `application/problem+json`. `title` holds a stable code.

| Status | `title` | What to do |
|---|---|---|
| 400 | `invalid-parameter`, `invalid-query`, `invalid-tile` | Correct the request. `detail` names the fault |
| 404 | `not-retained` | Ask for the latest build |
| 404 | `launches-not-ready`, `xc-not-ready`, `unknown-resource` from `/series` | Try again later |
| 404 | `no-launches`, `no-xc`, `no-tile`, `outside-domain` | There is nothing at this place |
| 404 | `not-kept` | The history has no such build |
| 404 | `not-found`, `unknown-*` | Correct the path |
| 405 | `method-not-allowed` | Use `GET` or `HEAD` |
| 409 | `product-unavailable`, `profile-unavailable` | This build lacks the data |
| 429 | `sample-limit` | Ask for fewer points, frames or layers |
| 429 | `rate-limit-exceeded` | Wait for `Retry-After` |
| 503 | `publication-unavailable`, `resource-limit`, `rate-limit-unavailable` | Wait for `Retry-After` |
| 503 | `publication-invalid`, `publication-incomplete`, `coverage-unavailable`, `airspace-unavailable` | Stored data are missing or damaged |
| 500 | `internal-error` | Report a bug |
