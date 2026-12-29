# Operations

Run staging and production operations via GitHub Actions on `main`. Concurrency
locks scope per environment and model (`forecast-<env>-<model>`), so different
models run in parallel while same-model builds serialize. For incident triage and
recovery steps, see [runbook](runbook.md).

## Deployments

[AV Layers](https://www.windmark.app/) runs on
[Cloudflare Pages](https://windy-av-preview.pages.dev/).
Workers serve the [forecast API](https://windy-av-api-production.jdorrance.workers.dev/docs)
and [MCP tools](../apps/mcp/README.md).
The [Actions history](https://github.com/avlayers/av-layers/actions) records
verification, deployments, forecasts, and terrain imports.

## Set up an environment

Configure repository secrets `CLOUDFLARE_ACCOUNT_ID` and `OPENAIP_API_KEY`
([airspace](#airspace-data)) and protected `staging` / `production` GitHub
environments:

- **Secrets**: `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit, Pages Edit, R2
  bucket config read), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (Object
  Read & Write on that environment's bucket), and a distinct 32-byte hex
  `FORECAST_SHARD_CREDENTIAL_KEY` per environment. The
  [archive](#forecast-archive) and [satellite tiles](../apps/tiles/README.md#environment-presets)
  have their own.
- **Variables**: `API_BASE_URL`, `PAGES_PROJECT_NAME`, and optional
  `TERRAIN_CATALOG_REF` ([terrain data](#terrain-data)) and
  `VITE_SATELLITE_TILES` (tile URL template; setting it also deploys
  `@av/tiles`). Bucket names live in [wrangler.json](../apps/api/wrangler.json).

Provision the R2 bucket (`r2.dev` disabled), retention lock, lifecycle rules,
and Pages project once per environment (repeat for production):

```sh
pnpm exec wrangler r2 bucket create windy-av-layer-staging
pnpm exec wrangler r2 bucket dev-url disable windy-av-layer-staging
pnpm exec wrangler r2 bucket lock add windy-av-layer-staging forecast-builds builds/ --retention-days 2
pnpm exec wrangler r2 bucket lifecycle add windy-av-layer-staging forecast-build-expiry builds/ --expire-days 3
pnpm exec wrangler r2 bucket lifecycle add windy-av-layer-staging terrain-checkpoint-expiry terrain/checkpoints/ --expire-days 7
pnpm exec wrangler pages project create windy-av-preview-staging --production-branch main
```

- Prepare checks the existing bucket lock via the Cloudflare API before issuing
  credentials and leaves the rule unchanged; keep it enabled through every build
  and its retention.
- `pnpm operations --help` lists each operation and required variables
  ([workflow-env.ts](../scripts/workflow-env.ts)); missing/invalid variables
  exit 2. Deploy, maintenance, and resumed forecasts also require `GH_TOKEN`.
- For a new environment, [deploy the API and clients](#deploy-the-api-and-clients)
  before running Forecast so publication can match the deployed API's reader.

## Forecast archive

[`apps/archive`](../apps/archive/README.md) writes immutable ledgers, rosters,
point extracts and regional WRF grids to `windy-av-archive` and
`windy-av-archive-staging` (`r2.dev` disabled; schemas in
[data](data.md#historical-archive-format-windy-av-archive)). Configure
`R2_ARCHIVE_ACCESS_KEY_ID` and `R2_ARCHIVE_SECRET_ACCESS_KEY` (Read Only on live
bucket, Read & Write on archive bucket).

[forecast-archive.yml](../.github/workflows/forecast-archive.yml) serializes
`run-cycle` per environment. Production has an hourly cron at `:35`, which GitHub
[often skips](#check-a-failure). After Forecast
or Forecast maintenance completes on `main`,
[archive-dispatch.ts](../scripts/archive-dispatch.ts) selects models and
environments from publication artifacts and rollback receipts with an
activation or an unconfirmed outcome. Manual dispatch accepts either environment.

Each cycle drains activation segments and confirmation receipts, persists
coordinate and attribution rosters, then archives recoverable builds within
a 35-minute soft budget. Rolled-off builds go first, then earliest expiry.
For native profiles, dispatch manually with `-f extract-profiles=true`.
Check the uploaded `summary.json` for deferred or permanently lost builds.

Scheduled runs compact through yesterday when the archive step starts during
UTC hour `06` or `18`; days without such a run wait for the next one. Each model
retries an unfinished check for late rows before advancing its
[checkpoint](../apps/archive/src/compact-checkpoint.ts).
To recover one UTC cycle date without advancing the checkpoint, set `compact-date`.

```sh
gh workflow run forecast-archive.yml --ref main -f environment=production \
  -f models=gfs -f compact-date=2026-12-14
```

## Publish a forecast

```sh
gh workflow run forecast.yml --ref main -f environment=staging -f model=all
gh workflow run forecast.yml --ref main -f environment=production -f model=gfs \
  -f cycle=2026-12-13T06:00:00Z
```

- **Dispatch**: [av-clock](https://github.com/avlayers/av-clock) dispatches
  production builds with `model` and `cycle` once upstream objects publish.
  `model=all` runs all upstream-reading models sequentially (WRF models arrive
  via `repository_dispatch`; see
  [extensions](extensions.md#publish-an-external-cycle)). Already-published
  cycles skip unless `-f allow-same-cycle=true`; pass
  `-f retain-full-artifacts=true` to keep full artifacts.
- **Revision**: the plan job waits up to 20 min while a Deploy run on `main`
  is in flight. Plan, shards and publish use the commit named by the
  environment's `/healthz` `deploymentId`. A missing SHA or one outside `main`
  fails planning. If `forecast.yml` or `forecast-model.yml` differs, the plan
  falls back to the dispatched commit only after its own push Deploy passes.
  `-f ref=SHA` pins a commit on `main` without waiting and fails if its
  forecast YAML differs. The plan job's
  summary shows the revision and its source (`healthz`, `input`, `head`). Model
  selection runs at the dispatched commit, so a newly added model fails to plan
  until its deploy serves. A forecast fix runs once its deploy is green, or
  sooner with `-f ref=MERGE_SHA`.
- **Polling**: an explicit `cycle` waits up to 25 min for GFS/RRFS inventories
  or 40 min for ICON-EU/ICON-CH1/ICON-CH2/ICON/HRDPS sentinel objects. Without `cycle`, providers
  discover the latest complete run.
- **Pipeline stages** (timeouts and concurrency live in
  [forecast-model.yml](../.github/workflows/forecast-model.yml) and
  [models.json](../packages/contracts/config/models.json)):
  - **Terrain & plan** (`forecast-terrain`, `forecast-plan`): prepares/validates
    R2 terrain, verifies deployed API `/healthz` manifest support and
    [reader digest](../packages/contracts/src/reader-digest.ts), seals temporary
    R2 credentials, and freezes `plan.json` and coverage in `_control/` and the
    bootstrap artifact.
  - **Shards** (`forecast-shard`, parallel): builds frame groups within the
    4 GiB working-set / 8 GiB RSS budget
    ([capacity.ts](../apps/batch/src/capacity.ts)).
    The [GFS plan](../apps/batch/src/whole-domain/capacity.test.ts)
    lists 72 hourly map shards ahead of 8 outlook shards, up to 40 in parallel.
  - **Publish** (`forecast` / `build-publish`): merges 24-frame scalar groups
    ([serving-groups.ts](../apps/batch/src/serving-groups.ts)), validates
    receipts and freshness ([publication.ts](../apps/batch/src/publication.ts)),
    runs a signed live [candidate probe](../scripts/candidate-probe.ts) via a
    1-minute private R2 grant, commits the pointer via compare-and-swap,
    confirms live serving, and cleans up expired builds.
  - **Auto-recovery**: if two fresh post-commit reads reproduce the same content
    fault, the publisher restores the previous verified build while the pointer
    ETag still matches. The workflow run stays failed after recovery; inspect
    `serving.json` for both activations and recovery status.
- **Retries & retention**: `gh run rerun <run_id> --failed` reuses completed
  shards, matching provenance, and any already-uploaded or committed manifest
  within the 3-hour plan deadline (and finishes serving verification and cleanup
  for an already-committed build). Builds retain
  for 2 days (`builds/` bucket lock); R2 expires `builds/` after 3 days and
  `terrain/checkpoints/` after 7 days. Terrain catalogs, prepared arrays,
  coverage, and pointers have no age-based expiry.

### Series copy

After a committed forecast uploads `forecast-published-{model}`,
[forecast-series.yml](../.github/workflows/forecast-series.yml) copies map data
(excluding native wind) into `series/v1/{model}/{buildId}/` so offline downloads
read up to 12 hours per tile in one range
([wind-series.ts](../packages/contracts/src/wind-series.ts);
`GET .../series/pack?order=plane` streams one plane across the window). It
verifies digests and writes `index.json` last.

The [series job](../apps/batch/src/wind-series.ts) rereads the pointer before
pruning via the [shared indexed-copy retention rule](../apps/batch/src/indexed-copy-retention.ts).
When latest stays the same, the ending pointer protects the copied build,
ending latest and the newest ending retained ID other than the copied build.
If latest changes, the job unions the starting set for the copied build with
the ending set for the new latest. If the pointer disappears between reads, it
deletes nothing. Pruning removes top-level `index.json` before payload chunks.
`series/` sits outside the `builds/` bucket lock and has no R2 lifecycle expiry.
To recover a missing or retired copy for any still-retained build, republish it
by dispatching `forecast-series.yml` with `-f build-id=BUILD_ID`:

```sh
gh workflow run forecast-series.yml --ref main -f environment=production -f model=gfs
gh workflow run forecast-series.yml --ref main -f environment=production -f model=gfs \
  -f build-id=BUILD_ID
```

### Launch file

The same workflow writes `launches/v1/{model}/{buildId}.bin`
([launch-file.ts](../packages/contracts/src/launch-file.ts)): the stars, wind,
lift and hazard inputs of every named launch for the whole run, served one zoom
8 tile at a time by `GET .../launches/8/{x}/{y}`. The job skips a build that has
its file and removes files of builds the pointer no longer retains. Until the
file lands the route answers 404 `launches-not-ready`. The job summary gives its
size, reads, time and memory. A job that fails, runs past 90 minutes or is
displaced by newer runs leaves its run without a file; the second dispatch above
writes it. To withdraw a file, delete it; cached tiles can last until the build
expires. After a retired model's last run, delete its `launches/v1/{model}/` files.

In production the job also copies each retained build's launch file, with its
gzipped manifest, to `history/v1/{model}/` before it removes any, so a past
day's forecast can be read after its build expires. The
[archive](#forecast-archive) keeps the same launches for studies, in parts too
large to read per question and without the 750 m wind. The API serves the last
30 UTC days of it under `/v1/history/{model}/runs`
([history.ts](../apps/api/src/history.ts)); nothing prunes it; it grows by about
0.2 GB a day (estimated). Both that listing and the storage report count a run
as kept only when both `.bin` and `.json.gz` are present without `.withdrawn`
([history.ts](../packages/contracts/src/history.ts)); the storage report still
counts every object and byte under `history/v1/{model}/`. A run whose launch file was never written has no
history: dispatch it before its build expires. To withdraw one, write an empty
`history/v1/{model}/{buildId}.withdrawn`, after which the job never copies the
run and the API never serves it, then delete the history `.json.gz` and, after
the next job run, the `.bin`. History
answers are cached to the end of the UTC hour, so a withdrawn run stops being
served within the hour.

### XC file

`forecast-series.yml` also writes `xc/v1/{model}/{buildId}.bin`
([xc-file.ts](../packages/contracts/src/xc-file.ts)): whole-domain Open and
Closed-circuit XC reach, around the newest verified [airspace release](#airspace-data),
across daylight map frames and the four canonical wing
polars (`pg-club`, `pg-sport`, `pg-comp`, `hang-glider`), served by
`GET .../xc/{z}/{x}/{y}` (`0/0/0` overview and `5/{x}/{y}` detail tiles). The
job skips builds that already have their file and deletes files of builds the
pointer no longer retains. Until the file lands, the route answers 404
`xc-not-ready`. Re-run via `forecast-series.yml` dispatch above if a run is
missed; delete `xc/v1/{model}/` after retiring a model.

For every configured model the [same job](../scripts/xc-file.ts) writes
`route-weather/v2/{model}/{buildId}/` from its verified map reads (and drains
transitional `route-weather/v1/` copies during retention).
[Inputs](../packages/contracts/src/route-weather.ts) follow the XC grid.
At native spacing each cell stores the original scalar codes. Finer grids
also need the interior and coverage-edge hazard inputs plus same-column LCL
clearance (`minClr`) for each XC cell.
The writer reads the additional two field levels once per frame. The
route search chooses the resolution for each requested window and still
evaluates daylight, crests, nearby hazards and airspace.

After deploying a route-weather prefix change:

1. Check active builds in `/v1/catalog` against scheduled Series, Launch and
   XC jobs. [Dispatch the copy job](#series-copy) for each missing build,
   staggering models. Existing `xc/v1` tiles refresh on the next cycle.
2. Read `routeWeather` in the XC job summary. A new copy reports objects and
   bytes even when the reach file says `present`. For `unsupported layout` or
   `unsupported inputs`, check grid, horizon, fields, terrain and strides.
3. Allow 60 s for cached directory misses to expire. For each build try a
   fresh daylight `route-estimate` query. Confirm `X-Av-Response-Cache: miss`
   and both `lattice` and `route-weather` in `Server-Timing`. Retry a fallback
   in isolation before republishing. [Scratch pressure](serving-budgets.md#serving-resource-budgets)
   can select a slower reader.

[Publication](../scripts/route-weather.ts) stages one forecast frame at
a time on disk (up to 3.40 GB on current grids). Immutable parts precede
`index.bin`. The XC file and inputs resume independently. Pruning uses the same
[shared indexed-copy retention rule](../apps/batch/src/indexed-copy-retention.ts)
as the [series job](#series-copy), removing top-level `index.bin` before
payload parts and deleting nothing if the pointer disappears between reads. To
recover a missing or retired copy for any retained build, republish it by
re-dispatching `forecast-series.yml` with `-f build-id=BUILD_ID`. The
[storage report](../apps/batch/src/storage-report.ts) classifies both `series`
and `route-weather` copies by kept build, top-level index presence, and
projected stable-pointer removal, reporting unreferenced copies when the
sampled pointer is missing. After retiring a model, remove its prefix with the
other optional files.

The API uses `AV_ROUTE_WEATHER=*` for all models. Set a comma-separated
list for a partial rollout or clear it to restore the hourly and frame
readers on cache misses. If an answer was wrong, also bump the
[route estimate cache version](../apps/api/src/xc-estimate.ts) in that
deployment to retire cached answers. See [route estimate budgets](serving-budgets.md#serving-resource-budgets).

### Lift map delivery

Lift uses numeric `map-data` on the GPU. On a shader failure
[`cpu-lift-host.ts`](../apps/preview/src/features/lift-map/cpu-lift-host.ts)
takes over. If both hosts fail the app shows `Map can't draw on this device`.
The Worker records `lift-raster-fallback` events with scope `device` for GPU
failure and `cpu` for both (10% production sampling).

## Resume a build

```sh
gh workflow run forecast.yml --ref main -f environment=staging -f model=gfs \
  -f resume-run-id=RUN_ID
```

Downloads the compact forecast artifact (`plan.json`, coverage, terrain
descriptor), verifies remote receipts, and commits the pointer within the
original deadline (or completes serving/maintenance checks if already
committed).

Resume runs on `main`. If the [producer recipe](../apps/batch/README.md#parallel-builds)
changed, dispatch a fresh build. For a matching recipe, if publication stopped on a
[`readerDigest`](../packages/contracts/src/reader-digest.ts) mismatch (which
covers product config, planned grids, and descriptors, excluding manifest and
artifact schemas), deploy the API from `main` first, then resume. Staging
deploys only on manual dispatch.

## Deploy the API and clients

```sh
gh workflow run deploy.yml --ref main -f environment=staging
```

Pushes to `main` deploy production automatically, one run at a time. A run
that `main` has moved past still deploys its green commit unless production's
`/healthz` already serves that commit or a later one, so a red newer commit
never strands it and production never moves back. CI and deploys run on 4 vCPU
x64 [RunsOn](https://runs-on.com) runners (x64 for pinned `rasterio 1.4.3`);
fork/Dependabot PRs and forecast jobs run on `ubuntu-24.04`.

Deploy sequence ([operations.ts](../scripts/operations.ts)):

1. Runs CI, stages [airspace](#airspace-data) and builds v1, then adds v2
   at `/v2/` ([swap.md](swap.md)).
   When `vars.VITE_SATELLITE_TILES`
   is set on the GitHub environment, deploys [`@av/tiles`](../apps/tiles/README.md)
   with any configured satellite secrets (`wrangler deploy --secrets-file`) before
   the API, checks `tiles*.windmark.app/healthz` for the new
   `AV_DEPLOYMENT_ID`, and on failure rolls `@av/tiles` back to its prior live
   version (`pnpm --filter @av/tiles exec wrangler rollback --env production`)
   and stops the deploy. Then checks the built shell against the previous API in
   Chromium. Production requires one active Worker version answering `/v1/catalog`.
2. Deploys the Worker and waits for `/healthz` and the catalog to agree on
   deployment ID. [Probes](../scripts/smoke-api.ts) check each available
   model's latest build, retained list, point, provenance and map data. A missing catalog entry, loss of an available unexpired
   model, digest error or build ID mismatch fails the check. Previously
   unavailable builds and unsupported map formats warn. After a failed check,
   retries once after 30 s, then rolls back if a previous version is known.
3. Runs Chromium checks of the live shell against the new API (map + launch
   forecast).
4. Promotes Pages and verifies deployment ID, revision, security headers, and
   immutable assets. On Pages promotion failure, restores and verifies Pages
   before rolling back the Worker; if Pages recovery is ambiguous or fails,
   leaves the compatible Worker in place.
5. Deploys and probes the [MCP Worker](../apps/mcp/README.md#deploy).
   MCP failures warn and leave the release green.

For a route-weather prefix change, [backfill and verify active builds](#xc-file).

A failed production deploy opens the issue `fix(api-ops): main deploy failing`,
assigned to the pusher; later failures comment on it and the next production
deploy that releases and passes its checks closes it. A run that skips its
release closes nothing. A green deploy serving stale airspace (below)
does the same with `fix(airspace): deploy serving stale airspace`, one without v2
([swap.md](swap.md)) with `fix(web): deploy without v2`, and a failed MCP deploy
with `fix(api-ops): MCP deploy failing`, which closes only on a run that deployed
and checked the MCP Worker.

For early withdrawal, purge the build's [front-cached paths](serving-budgets.md#api-caches-and-concurrency)
from [Workers Cache](https://developers.cloudflare.com/workers/cache/purge/).

## Roll back or clean up

- **Rollback**: points a model back to an unexpired retained build with >= 10
  minutes of map hours remaining (`rollback-<env>-<model>` lock; R2 ETag CAS).
  `/v1/catalog` and `latest` report displaced IDs in `rolledBackFrom`. Open
  tabs learn of rollbacks on the next refresh after the 15 s pointer cache
  expires. The optional `activation`
  pair orders rollbacks by model pointer epoch, then sequence. A later rollback
  can restore a displaced run. Check `maintenance.json`
  (`rollbackOutcome`, `servingOutcome`).

```sh
gh workflow run maintenance.yml --ref main -f environment=staging -f model=gfs \
  -f action=rollback -f build-id=RETAINED_BUILD_ID
```

- **Cleanup**: deletes unreferenced build prefixes whose newest object is >= 2
  days old (`cleanup-<env>-<model>` + `forecast-storage-<env>-<model>` locks so
  cleanup never races active uploads). When a forecast job reports **Forecast
  cleanup failed** after verified serving, rerun only this action for the
  reported environment and model. Storage errors preserve the pointer; a
  missing latest manifest requires publication or verified rollback before
  cleanup.

```sh
gh workflow run maintenance.yml --ref main -f environment=staging -f model=gfs \
  -f action=cleanup
```

- **Storage report**: measures retained/unreferenced builds by part, kept and
  removable series and compact route weather copies under the sampled stable
  pointer (top-level index presence cannot prove integrity), launch files and
  history, and XC files (`report-<env>-<model>` lock). [Cost allocation](research/costs.md)
  tests a way to split monthly spend on synthetic bills; real costs are open in
  [#1032](https://github.com/avlayers/av-layers/issues/1032).

```sh
gh workflow run maintenance.yml --ref main -f environment=production -f model=rrfs \
  -f action=report
```

## Retire compatibility code

```sh
pnpm release:matrix --api https://windy-av-api-production.jdorrance.workers.dev
```

Run from the candidate revision against staging and production.
[release-matrix.ts](../scripts/release-matrix.ts) lists each compatibility
branch, active retained builds using it, and its retirement window (device code
waits for offline-pack expiry). Delete the branch, its
[retained-writer fixtures](../tests/fixtures/retained-writers/README.md), and
its date comment together.

## Terrain data

Run [terrain.yml](../.github/workflows/terrain.yml) from `main` to import and
verify Copernicus GLO-90 COGs in R2
([terrain guide](../apps/batch/src/terrain/README.md)). Precedence for catalog
selection: workflow `terrain-catalog-ref` input → environment
`TERRAIN_CATALOG_REF` variable → production pin in
[forecast-model.yml](../.github/workflows/forecast-model.yml).

## Ridge tiles

[ridge.yml](../.github/workflows/ridge.yml) builds the terrain response behind
the ridge lift Field into `terrain/ridge/{build}/` on manual dispatch. v1 pins its
builds in [ridge-release.ts](../apps/preview/src/features/ridge/ridge-release.ts),
v2 in [slopes.ts](../packages/feed/src/live/maps/ridge/slopes.ts). Follow the
[release steps](../apps/batch/src/ridge/README.md#close-up-response).

## Airspace data

[airspace.yml](../.github/workflows/airspace.yml) rebuilds openAIP tiles every
Monday (and on build changes) into a draft release `airspace-<date>-<run>`
(auto-published starting 2027-01-13; `OPENAIP_API_KEY` checks per-country
counts). After reviewing a shrink-guard stop, run
`gh workflow run airspace.yml --ref main -f accept-shrink=true`.

Publishing a production release triggers [deploy.yml](../.github/workflows/deploy.yml).
[airspace-release.ts](../scripts/airspace-release.ts) checks SHA-256 and tile
counts against `manifest-v<format>.json`. The primary release must match
`TILE_FORMAT` (v2) and contain both TMZ and RMZ equipment codes. Deploy sets
`VITE_AIRSPACE` to the newest passing tag and serves it at `/airspace/<tag>/`.
A second verified release for open tabs may use v1.

Deploy warns on a skipped release and fails if no primary qualifies.
Serving an older tag than the newest in `TILE_FORMAT` or one over 21 days old
opens an issue in production. Publish a release built in the new
`TILE_FORMAT` before deploying a format bump. See
[airspace README](../apps/preview/src/features/airspace/README.md).

## Check a failure

```sh
gh run list --workflow forecast.yml --limit 5
gh run view RUN_ID --log-failed
```

Inspect uploaded receipt artifacts:

- `publication.json`: committed pointer update.
- `failure.json`: `not-attempted`, `unconfirmed` (resume with `resume-run-id`),
  or `committed`.
- `serving.json`: post-commit live API probe (`slow` warns on reach/timeout
  exhaustion; 5xx or wrong build fails the run).
- `maintenance.json`: cleanup or rollback outcome (runs after serving check).

[health.yml](../.github/workflows/health.yml) checks models enrolled in
`monitoring.environments` (two at a time, 5 min cap) using `monitoring`
thresholds (`warnings` like `outlook-missing` warn without failing). Its cron is hourly
at `:41`, but GitHub starts about four runs a day (December 2026); dispatch it
for a current answer. Correlate
`forecast-stage`, `forecast-published`, and `forecast-failure` logs by model,
build, run, and attempt (`phasesMs` splits shard time into `acquireMs`,
`deriveMs`, `packMs`, `renderMs`, `uploadMs`).

For incident recovery procedures, see [runbook](runbook.md). Re-verify after
recovery:

```sh
gh workflow run health.yml --ref main -f environment=staging -f model=gfs
gh run list --workflow health.yml --limit 5
```
