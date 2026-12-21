# Operations

Run staging and production operations via GitHub Actions on `main`. Concurrency
locks scope per environment and model (`forecast-<env>-<model>`), so different
models run in parallel while same-model builds serialize. For incident triage and
recovery steps, see [runbook](runbook.md).

## Deployments

Live applications: [Windmark](https://www.windmark.app/) (Pages origin:
[windy-av-preview.pages.dev](https://windy-av-preview.pages.dev/)) and
[API documentation](https://windy-av-api-production.jdorrance.workers.dev/docs).
The [Actions history](https://github.com/avlayers/av-layers/actions) records
verification, deployments, forecasts, and terrain imports.

## Set up an environment

Configure repository secret `CLOUDFLARE_ACCOUNT_ID` and protected `staging` /
`production` GitHub environments:

- **Secrets**: `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit, Pages Edit, R2
  bucket config read), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (Object
  Read & Write on that environment's bucket), and a distinct 32-byte hex
  `FORECAST_SHARD_CREDENTIAL_KEY` per environment.
- **Variables**: `API_BASE_URL`, `PAGES_PROJECT_NAME`, and optional
  `TERRAIN_CATALOG_REF` ([terrain data](#terrain-data)). Bucket names live in
  [wrangler.json](../apps/api/wrangler.json).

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
point/profile extracts, and regional WRF grid archives to `windy-av-archive` and
`windy-av-archive-staging` (`r2.dev` disabled; schemas in
[data](data.md#historical-archive-format-windy-av-archive)). Configure
`R2_ARCHIVE_ACCESS_KEY_ID` and `R2_ARCHIVE_SECRET_ACCESS_KEY` (Read Only on live
bucket, Read & Write on archive bucket).

[forecast-archive.yml](../.github/workflows/forecast-archive.yml) serializes
`run-cycle` per environment. Production runs hourly at `:35`. After Forecast
or Forecast maintenance completes on `main`,
[archive-dispatch.ts](../scripts/archive-dispatch.ts) selects models and
environments from publication artifacts and rollback receipts with an
activation or an unconfirmed outcome. Manual dispatch accepts either environment.

Each cycle drains activation segments and confirmation receipts, persists
coordinate and attribution rosters, then archives recoverable builds within
a 35-minute soft budget. Rolled-off builds go first, then earliest expiry.

Scheduled runs compact through yesterday when the archive step starts during
UTC hour `06` or `18`. Each model retries an unfinished check for late rows
before advancing its [checkpoint](../apps/archive/src/compact-checkpoint.ts).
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
  is in flight, then plan, shards and publish check out the commit the
  environment's `/healthz` `deploymentId` names, when it is on `main` and its
  `forecast.yml` and `forecast-model.yml` match the dispatched commit; otherwise
  they run the dispatched commit with a warning once its own push Deploy run
  has passed, and fail before that. `-f ref=SHA` pins a commit on
  `main` without waiting and fails if its forecast YAML differs. The plan job's
  summary shows the revision and its source (`healthz`, `input`, `head`). Model
  selection runs at the dispatched commit, so a newly added model fails to plan
  until its deploy serves. A forecast fix runs once its deploy is green, or
  sooner with `-f ref=MERGE_SHA`.
- **Polling**: an explicit `cycle` waits up to 25 min for GFS/RRFS inventories
  or 40 min for ICON-EU/ICON/HRDPS sentinel objects. Without `cycle`, providers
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
    ([capacity.ts](../apps/batch/src/capacity.ts)). GFS schedules 40 map shards
    first, then 8 outlook shards.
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
  shards and matching provenance within the 3-hour plan deadline. Builds retain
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
verifies digests, writes `index.json` last, and prunes older copies beyond the
copied build and the newest other retained ID. `series/` sits outside the
`builds/` bucket lock and has no R2 lifecycle expiry, so this workflow is what
removes old copies.

```sh
gh workflow run forecast-series.yml --ref main -f environment=production -f model=gfs
gh workflow run forecast-series.yml --ref main -f environment=production -f model=gfs \
  -f build-id=BUILD_ID
```

### Lift map delivery

New builds publish `usable-lift-msl` and `usable-lift-agl` as `samples-only`
with numeric `map-data` and zero `.pmtiles` archives. The API retains `/tiles/`
and `legacyLiftDelivery` compatibility until expiring raster builds age out
(`pnpm release:matrix`, [#478](https://github.com/avlayers/av-layers/issues/478)).
Devices without WebGL2 shader support fall back to
[cpu-lift-host.ts](../apps/preview/src/features/lift-map/cpu-lift-host.ts) (3
consecutive failures show `Map can't draw on this device`). Worker logs emit
`lift-raster-fallback` once per page (`scope: device` or `cpu`, 10% production
sampling).

## Resume a build

```sh
gh workflow run forecast.yml --ref main -f environment=staging -f model=gfs \
  -f resume-run-id=RUN_ID
```

Downloads the compact forecast artifact (`plan.json`, coverage, terrain
descriptor), verifies remote receipts, and commits the pointer within the
original deadline (or completes serving/maintenance checks if already
committed).

If publication stopped on a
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

1. Runs CI, builds preview and API, verifies production has one active Worker
   version answering `/v1/catalog`, and runs Chromium checks of the candidate
   shell against the previous API.
2. Deploys the Worker, waits for catalog/deployment ID propagation (~2 min), and
   probes every available model's latest build, retained list, point,
   provenance, map-data, and front-cache hits (models without a servable build
   or format mismatches warn; SHA-256 or `buildId` mismatches fail). On probe
   failure, retries once after 30 s, then runs `wrangler rollback` (skipped on a
   new environment).
3. Runs Chromium checks of the live shell against the new API (map + launch
   forecast).
4. Promotes Pages and verifies deployment ID, revision, security headers, and
   immutable assets. On Pages promotion failure, restores and verifies Pages
   before rolling back the Worker; if Pages recovery is ambiguous or fails,
   leaves the compatible Worker in place.
5. Deploys the [MCP Worker](../apps/mcp/README.md#deploy) and checks its
   health, tool list and one forecast call (each of two checks stops within 4
   minutes); a failed deploy
   or check rolls it back (a first deploy has nothing to roll back to) and
   warns, and the release stays green.

A failed production deploy opens the issue `fix(api-ops): main deploy failing`,
assigned to the pusher; later failures comment on it and the next production
deploy that releases and passes its checks closes it. A run that skips its
release closes nothing. A green deploy serving stale airspace (below)
does the same with `fix(airspace): deploy serving stale airspace`, and a failed
MCP deploy with `fix(api-ops): MCP deploy failing`, which closes only on a run
that deployed and checked the MCP Worker.

Manual early withdrawal of a build also requires purging its tile path from
[Workers Cache](https://developers.cloudflare.com/workers/cache/purge/).

## Roll back or clean up

- **Rollback**: points a model back to an unexpired retained build with >= 10
  minutes of map hours remaining (`rollback-<env>-<model>` lock; R2 ETag CAS).
  `/v1/catalog` and `latest` report displaced IDs in `rolledBackFrom` so open
  tabs offer **Update** after the 15 s pointer cache. The optional `activation`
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

- **Storage report**: measures retained/unreferenced builds by part and series
  copies (`report-<env>-<model>` lock).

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

## Airspace data

[airspace.yml](../.github/workflows/airspace.yml) rebuilds openAIP tiles every
Monday (and on build changes) into a draft release `airspace-<date>-<run>`
(auto-published starting 2027-01-13; `OPENAIP_API_KEY` checks per-country
counts; rerun with `accept-shrink` after reviewing a shrink-guard stop).

Publishing a release triggers [deploy.yml](../.github/workflows/deploy.yml),
which verifies SHA-256 and tile counts against `manifest-v<format>.json`
([airspace-release.ts](../scripts/airspace-release.ts)), serves the two newest
releases matching `TILE_FORMAT` at `/airspace/<tag>/`, and builds with
`VITE_AIRSPACE=<newest>`. A release without its manifest, or one that fails
download or verification, is skipped with a warning and the next older release
serves instead; deploy fails only when no release in `TILE_FORMAT` passes.
Airspace is stale when the served release is not the newest in `TILE_FORMAT`
or is older than 21 days; a deploy serving it opens an issue. Publish a release
built in the new `TILE_FORMAT` before deploying a format bump. See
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

Hourly [health.yml](../.github/workflows/health.yml) checks models enrolled in
`monitoring.environments` (two at a time, 5 min cap) using `monitoring`
thresholds (`warnings` like `outlook-missing` warn without failing). Correlate
`forecast-stage`, `forecast-published`, and `forecast-failure` logs by model,
build, run, and attempt (`phasesMs` splits shard time into `acquireMs`,
`deriveMs`, `packMs`, `renderMs`, `uploadMs`).

For incident recovery procedures, see [runbook](runbook.md). Re-verify after
recovery:

```sh
gh workflow run health.yml --ref main -f environment=staging -f model=gfs
gh run list --workflow health.yml --limit 5
```
