# Operations

Run production and staging operations through GitHub Actions on `main`.
Concurrency locks are scoped per environment and model (`forecast-<env>-<model>`),
so different models build and publish in parallel while same-model runs and
maintenance serialize.

## Set up an environment

Configure repository secret `CLOUDFLARE_ACCOUNT_ID` and create protected
`staging` and `production` GitHub environments with:

- Secrets: `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit + Pages Edit + R2 bucket
  configuration read),
  `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` with Object Read & Write access
  to that environment's bucket, and a distinct 32-byte hexadecimal
  `FORECAST_SHARD_CREDENTIAL_KEY` for each environment.
- Variables: `API_BASE_URL`, `PAGES_PROJECT_NAME`, and optional
  `TERRAIN_CATALOG_REF` to select a [terrain catalog](#terrain-data). Bucket names come
  from [wrangler.json](../apps/api/wrangler.json).

Create the R2 bucket (with `r2.dev` disabled) and Cloudflare Pages project once
per environment:

```sh
pnpm exec wrangler r2 bucket create windy-av-layer-staging
pnpm exec wrangler r2 bucket dev-url disable windy-av-layer-staging
pnpm exec wrangler r2 bucket lock add windy-av-layer-staging forecast-builds builds/ --retention-days 2
pnpm exec wrangler r2 bucket lifecycle add windy-av-layer-staging forecast-build-expiry builds/ --expire-days 3
pnpm exec wrangler r2 bucket lifecycle add windy-av-layer-staging terrain-checkpoint-expiry terrain/checkpoints/ --expire-days 7
pnpm exec wrangler pages project create windy-av-preview-staging --production-branch main
```

Provision the same lock and lifecycle rules for production. Prepare checks the existing
bucket lock through the Cloudflare API before issuing credentials; it never
changes the rule. Keep the rule enabled throughout each build and its retention.

`pnpm operations --help` lists each workflow operation and the variables it
reads, owned by [workflow-env.ts](../scripts/workflow-env.ts). An operation
lists every missing or invalid variable by name, one line each, and exits 2.
Deploy, maintenance and a resumed forecast also need `GH_TOKEN` for `gh`.

For a new environment, [deploy the API and Pages](#deploy-the-api-and-clients)
first, then run the Forecast workflow: publication waits for the deployed API's
reader for the model.

## Forecast archive

[`apps/archive`](../apps/archive/README.md) captures immutable historical
publication ledgers, self-describing coordinate rosters, covered point/profile
forecasts, and standalone regional WRF grid bundles into dedicated R2 archive
buckets (`windy-av-archive` and `windy-av-archive-staging`, both with `r2.dev`
disabled).

Configure scoped R2 S3 credentials (`R2_ARCHIVE_ACCESS_KEY_ID` and
`R2_ARCHIVE_SECRET_ACCESS_KEY` with Object Read Only on the live serving bucket
and Object Read & Write on the archive bucket) on each GitHub environment.
[`.github/workflows/forecast-archive.yml`](../.github/workflows/forecast-archive.yml)
runs `run-cycle` off-burst at `:35` past each hour (and via `workflow_dispatch`)
under `forecast-archive-<env>` concurrency:

1. Drains `catalog/{model}/latest.json` segments and live confirmation receipts
   across all configured models.
2. Persists content-addressed coordinate (`rosters/v1/{env}/coords/{rosterHash}.json.zst`)
   and attribution (`rosters/v1/{env}/attribution/{attributionHash}.json.zst`)
   snapshots combining model domain land probes, optional rights-cleared stations
   at `rosters/v1/{env}/stations-active.json`, and the named launch catalog.
3. Processes live unarchived builds ordered by urgency (rolled-off recoverable
   builds first, then `expiresAt` ascending) within a 35-minute soft budget:
   archives full planar-Zstd grids for `wrf-zarr-v3` regional models
   (`wrf-va-1km`, `wrf-nz-alps-1p5km`, `av-wrf`) and extracts covered point
   forecasts (`whole-shard` up to `256 MiB`, coalesced concurrent `range` reads
   above `256 MiB`), plus optional native donor profiles.
4. On scheduled runs at or after `06:00 UTC` (or when `compact-date` is
   dispatched), compacts the previous UTC cycle date into Morton-sorted
   partitions, picking up any late-arriving builds idempotently.

Run `pnpm --filter @av/archive run archive -- --help` for local CLI commands.

## Publish a forecast

Enter a configured model ID or **all** in the Forecast workflow:

```sh
gh workflow run forecast.yml --ref main -f environment=staging -f model=all
```

`all` selects every model that reads its own upstream (not the av-wrf
products). An explicit model ID selects one model. To rebuild a cycle av-clock
missed, send the same `workflow_dispatch` it sends, with the cycle as a UTC hour
in this exact form (av-wrf models arrive by `repository_dispatch` instead; see
[extensions](extensions.md)):

```sh
gh workflow run forecast.yml --ref main -f environment=production -f model=gfs \
  -f cycle=2026-12-13T06:00:00Z
```

[models.json](../packages/contracts/config/models.json) owns forecast
windows, rendered zoom and parallelism. Tune that entry, then run
`pnpm docs:generate`, `pnpm verify` and `pnpm capacity --model MODEL`
(exit 1 over budget, 2 on a bad flag or model; `--help` lists options).
Production builds have no GitHub cron: GitHub started scheduled runs hours late,
so [av-clock](https://github.com/avlayers/av-clock) dispatches each model with
`model` and `cycle` once every object that cycle's build reads is published.
`forecast.expectedRunsPerDay` sets each model's capacity plan.
Manual runs finish each model before starting the next. Without `cycle`, each model
discovers its latest complete upstream run. A GFS or RRFS `cycle` waits up to
25 minutes for every forecast hour's inventory; an ICON-EU, ICON or HRDPS `cycle` waits
up to 40 minutes for its first- and last-hour sentinel objects (DWD posts ICON-EU
`MH` well after the model fields). Already-published
cycles are skipped unless `-f allow-same-cycle=true` is passed. External cycle
events require a registered av-wrf (`wrf-zarr-v3`) model, an environment, and an explicit
UTC cycle. Pass
`-f retain-full-artifacts=true` to retain full build artifacts after a
successful run.

Each selected model runs `forecast-terrain` then `forecast-plan` in one job (200m
timeout), parallel `forecast-shard` jobs (180m timeout), and
`forecast` (`build-publish`, 180m timeout) to assemble, validate, publish to R2,
clean up expired builds, and verify live API serving. A new plan has three hours
from creation, including runner queues. Existing plans keep their original
deadline. Terrain preparation has a separate 90-minute limit per attempt, and a
retry starts only while a full attempt still ends within 185 minutes of the step.

Each model's `forecast.window` supplies its selected hours and `framesPerShard`.
The registry derives the shard
target from their frame count; set `framesPerShard` to 1 for one selected frame
per job. The [planner](../apps/batch/src/parallel.ts) balances those frames across
the target groups. Publish stages verified scalar inputs on disk and streams
24-frame sample groups through the [merger](../apps/batch/src/sample-pack-v5.ts).
[Compaction admission](../apps/batch/src/serving-groups.ts) checks temporary disk
against free space and caps download and upload lanes at 4, 2 or 1, whichever
fits the working set, before any transfer. It counts new serving outputs and live
downloaded inputs; existing local inputs use hardlinks. Completed groups release
their staged inputs. Profiles retain their compute groups. Validation HEADs every
remote object receipt once, and publication reuses those sealed receipts in the
same process; numeric wind receipts are checked again just before the pointer
commit.
Each model fits the job budget. The
`parallelism.jobs` budget (84) is the repository's ceiling for one model's
`max-parallel`, not the account's concurrency: GitHub ran at most 60 jobs at
once on 2026-12-09, so overlapping models queue shard jobs. That
costs latency, not failures. GFS keeps 40 simultaneous jobs for 48 shards: the
plan lists its 40 map shards first, so they start in the first wave and the 8
point-only outlook shards (75-168 h) follow as a short second wave.

GFS publishes about 25 minutes later per cycle than its 72 h maps alone need.
av-clock dispatches a model once its last frame hour (`window.endHour`, f168)
is published, and NOAA posts f168 24-26 minutes after f072. The plan's
admission also inventories every hour, f168 first, so a dispatch at f072 would
only hold the plan job polling (up to 25 minutes, often too short). The
follow-up is to dispatch and admit on `mapEndHour` and let the tail shards wait
for their own hours.

The
global worker default may be overridden per model; CPU and memory admission bounds
actual workers. Plans freeze rendered zoom,
worker ceilings and frame groups for their workers.

Rendered zoom selects a subset of the bundled coverage pyramid. Supported zoom
changes reuse the same terrain cache and preserve retained builds.
The [build budgets](../apps/batch/src/capacity.ts) admit a 4 GiB planned working
set and accept up to 8 GiB of observed process RSS, half of a 16 GiB
`ubuntu-24.04` runner. Worker selection and
compaction use the working-set limit.

If a shard fails, `gh run rerun <run_id> --failed` reuses completed shard artifacts while
the plan meets the [build elapsed budget](../apps/batch/src/capacity.ts),
its scoped credentials and the environment sealing key remain valid. Start a
new build after expiry or rotation. A shard that failed after uploading frame
provenance but before completing its receipt can be rerun too: when the
reacquired upstream objects match, it adopts the stored provenance, whose only
difference is the capture time. Changed upstream objects still need a new build.
A build keeps its starting revision when main advances. Planning checks the
deployed API's `/healthz` for [manifest support](../packages/contracts/src/publication.ts)
and a matching [reader digest](../packages/contracts/src/reader-digest.ts).
During deployment it retries a mismatch or failed request every 5 s for up to
12 attempts, with a minute for retries. If the mismatch persists, deploy the
API and re-dispatch the forecast. Publication checks again before moving the
pointer. A mismatch there requires deployment and
[resuming the completed artifact](#resume-a-build).

`forecast-terrain` prepares a missing R2 cache or validates the existing arrays,
reporting progress in the job log. Planning requires that cache; a missing cache
fails planning immediately.

Cold preparation stages verified source files in a bounded local cache and
commits each completed window to R2. `forecast-terrain` retries transport failures
and operation deadlines up to three attempts, reusing verified windows and the
local cache. Integrity and configuration failures stop immediately. The
[terrain CLI](../apps/batch/src/terrain/README.md#use-in-forecasts)
can prepare and upload the same arrays locally.

The prepare job signs [temporary R2 credentials](https://developers.cloudflare.com/r2/examples/authenticate-r2-temp-credentials/)
and seals them with the environment key and a fresh nonce. The envelope binds
the bucket, model, build ID, and deadline. Shards receive the sealed envelope and
the sealing key. Their credentials grant reads under the build, coverage, and
prepared terrain prefixes and conditional writes under the build prefix.
The credentials expire by the [build deadline](../apps/batch/src/capacity.ts).
Rotate the environment key between runs.

The bootstrap artifact carries the plan, envelope, and frozen coverage files.
The coordinator writes the plan and completed shard receipts under the build's
`_control/` prefix in R2. Publication reads and checks those receipts directly.
A retried shard can reuse its completed receipt while its plan is valid.
The build retention and cleanup rules include these control objects.

Planning uploads coverage and prepared terrain to R2 and records their receipts
in the frozen plan. Workers stage verified terrain from R2 and derive fine lift
surfaces from the same native weather frames. Assembly requires every grid's
complete shard set before validating and publishing the build.

[Publication admission](../apps/batch/src/publication.ts) checks configured source
age, useful rendered-map horizon and build lifetime. Source age and minimum
horizon come from [models.json](../packages/contracts/config/models.json).

After upload and readback, [the publisher](../scripts/candidate-probe.ts)
signs pinned requests for the deployed Worker. A private R2 grant binds the
environment, build and manifest digest for up to one minute. The publisher
deletes it after the probe. A failed read leaves the pointer unchanged.
Deploy the Worker to each environment before running its new publisher.

A failed live confirmation can trigger one recovery. Two fresh reads must
reproduce the same content fault on the same resource. The publisher verifies
the previous build and restores it only while the failed activation and
pointer ETag still match. Check `serving.json` for both activations and the
recovery result. The release stays failed after recovery.

Published builds are retained for 2 days; a model whose builds all expire stops being served.
Cleanup waits until every object in an unreferenced build has aged two days,
matching the `builds/` bucket lock. Scalar source inputs share that retention;
the build cleanup and lifecycle remove them with the other build objects.

R2 independently expires `builds/` objects three days after upload and
`terrain/checkpoints/` after seven days, including when workflows stop.
Keep the default seven-day multipart-abort rule. Cloudflare typically deletes
expired objects within 24 hours; see [object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/).
Terrain catalogs, source COGs, prepared arrays, coverage and model pointers have
no age-based expiry; later forecasts reuse them.

### Series copy

When a [Forecast](../.github/workflows/forecast.yml) run commits a build, it
uploads `forecast-published-{model}` with that build id. The
[series workflow](../.github/workflows/forecast-series.yml) then stores the map
data again under `series/v1/{model}/{buildId}/`, laid out so that an offline
download reads up to twelve forecast hours of a tile in one range
(`packages/contracts/src/wind-series.ts`). Stored chunks are frame-major.
`GET …/series/pack?order=plane` returns each planar chunk with one plane across
the window, which is what the map asks for while it warms later hours. It copies
every kind but native wind, checks each published object against its digest
first, and writes `index.json` last: a copy without its index is not served, and
the next run proves what is there by hash and writes the rest. It then removes
the copies of every build but the copied one and the greatest other retained id.

The copy leaves `builds/`, the manifest and the pointer unchanged. A forecast
that does not commit uploads no artifact, and this workflow writes nothing. A
failed copy leaves the forecast run as it finished: downloads read the published
map data frame by frame until a copy lands. The step summary says what it wrote.
`series/` is outside the `builds/` bucket lock and has no age-based expiry, so
this workflow is what removes old copies.

To copy the pointer's latest build, or one retained build, dispatch it:

```sh
gh workflow run forecast-series.yml --ref main -f environment=production -f model=gfs
gh workflow run forecast-series.yml --ref main -f environment=production -f model=gfs \
  -f build-id=BUILD_ID
```

### Lift map delivery

New builds publish `usable-lift-msl` and `usable-lift-agl` as `samples-only`
with numeric `map-data` and zero `.pmtiles` raster archives. Planning and
publication require numeric `map-data` whenever no raster layers are rendered.
The API keeps `/tiles/` and `legacyLiftDelivery` descriptor compatibility live
for retained raster builds until they expire (`pnpm release:matrix`, #478).

Devices whose GPU cannot run the numeric map shader colour `map-data` on the CPU
([cpu-lift-host.ts](../apps/preview/src/features/lift-map/cpu-lift-host.ts)).
Where that fails too, devices show `Map can't draw on this device` on builds
without lift rasters (or draw the legacy raster on retained raster builds). The
CPU host retries a failed colouring and gives up after three failures in a row.
Workers logs count `lift-raster-fallback` events once per page with `scope`
`device` when the GPU fails (the CPU then draws), and `cpu` when the CPU fails
too; production logs are sampled at 10%.

## Resume a build

Resume a retained build in its original environment without rebuilding tiles:

```sh
gh workflow run forecast.yml --ref main -f environment=staging -f model=gfs \
  -f resume-run-id=RUN_ID
```

Resume downloads the compact forecast artifact, verifies the source run on
`main`, checks recipe and coverage hashes, verifies remote receipts, and
commits the pointer within the original build deadline. After the deadline,
resume completes maintenance and serving checks for the committed latest build.

The compact artifact includes the frozen `plan.json`, coverage files and terrain
descriptor used to verify the publication.

Publication also refuses to move the pointer until the deployed API's
`/healthz` `readers` entry for the model equals the publisher's own
[`readerDigest`](../packages/contracts/src/reader-digest.ts): the product,
planned grids and descriptors the API admits a build against. A change to any
of them, including a layer removed or a method version moved on, fails the
publish until the API deploy from the same `main`; resume it afterwards. The
digest does not cover the manifest or artifact schemas. Staging
deploys only on dispatch, so dispatch it after such a merge.

## Deploy the API and clients

```sh
gh workflow run deploy.yml --ref main -f environment=staging
```

Pushes to `main` deploy production automatically. `deploy.yml` runs CI, builds
the clients, deploys the API Worker, and checks the complete model catalog.
A model without a servable publication (missing, expired, invalid or
incomplete) only logs a warning and skips its probes: forecast data problems
belong to the health monitor, not to code deploys. The catalog names the
Worker deployment that built it (`deploymentId`), so a catalog from an old
isolate that still answers after `/healthz` reports the new deployment is
retried for about two minutes. Deployment fails if the new deployment never
answers, if its catalog omits a registered model, or if a model the catalog
served before the deploy has no publication after it. A new environment has
none, so deploy it first and publish forecasts after. A failed check runs once
more after 30 s; when it fails again, the job rolls the Worker back to the
version live before the deploy (`wrangler rollback`) and fails. The first
deploy of an environment rolls nothing back. In production, a Worker that
exists must have one version taking all traffic and answer its catalog before
it is replaced; otherwise the deploy stops before it starts.
Hourly health checks the models enrolled for that environment, two at a time
with a five-minute deadline each. Enrollment lives in `models.json`. Every available
model is verified through its latest build, retained list, point, provenance, and
map-data (plus tile routes on retained raster builds), and any serving failure there
fails deployment. Numeric map data a
new Worker cannot parse (a format change) only warns until the model's next
build; a digest, identity or missing-grid fault in it fails the deploy, so corrupt latest
map data blocks deploys until a new build publishes or the model is rolled back.
The job records the production Pages ID, served revision and Worker version.
Chromium runs the candidate shell against the previous API, then the live
shell against the new API. It opens the map and a pinned launch forecast.
After promotion the job verifies the production deployment ID, revision,
security headers and immutable assets at each origin.

On failure it restores and verifies Pages before reverting the Worker.
An ambiguous promotion or failed Pages recovery leaves the compatible Worker
in place. Compare the IDs in the run summary with the active deployments
before retrying. A superseding push hands off to the next deploy.

CI and deploy run on the [RunsOn](https://runs-on.com) AWS stack that av-wrf
uses: 4 vCPU x64, spot for pull requests and on-demand on `main`. They stay on
x64 because the pinned terrain recipe (rasterio 1.4.3) has no Linux arm64 wheel.
Fork and Dependabot pull requests run CI on `ubuntu-24.04`, as do forecast jobs.

Deployment checks each available model's tile front cache with bounded repeated
GETs. Workers Cache serves tile hits before API admission; TTL ends by the
forecast expiry. Normal publication preserves unexpired builds. Manual early
withdrawal also requires purging that build's tile path from
[Workers Cache](https://developers.cloudflare.com/workers/cache/purge/).
Deployment versions use separate caches. Point and discovery routes retain
their request-time checks.

The Worker and browsers serve v5. Publish a fresh v5 forecast for each model
when cutting over an environment with older builds, then rerun deployment if
the serving probe stopped it. Existing v5 pins remain readable through expiry.

Clients fetch the selected model's latest manifest from the API on load or model
switch. An open session asks the catalog every 5 minutes and offers a later run
([forecast-session.ts](../apps/preview/src/features/forecast/forecast-session.ts)),
subject to the API's 15-second [pointer cache](serving-budgets.md).

## Roll back or clean up

Point a model back to an unexpired retained build:

```sh
gh workflow run maintenance.yml --ref main -f environment=staging -f model=gfs \
  -f action=rollback -f build-id=RETAINED_BUILD_ID
```

The target needs 10 minutes of map hours still ahead, checked again just before
the pointer moves. Pointer rollback leaves retained builds readable by ID.
`rollback` runs on its own concurrency lock (`rollback-<env>-<model>`), so it
starts immediately during a forecast build and serializes pointer writes via R2
ETag compare-and-swap retries with readback verification. New loads and model
switches pick up the rolled-back pointer after the 15-second pointer cache.
`/v1/catalog` and `/v1/models/:model/latest` list the displaced build IDs in
`rolledBackFrom` until a newer publish supersedes the rollback, so open tabs
displaying a displaced build receive the `Update` notice on their next catalog
poll and switch to the restored build when the pilot triggers `Update`
([forecast-session.ts](../apps/preview/src/features/forecast/forecast-session.ts)).

`maintenance.json` records the pointer in `rollbackOutcome` and the API check
in `servingOutcome`. A missing manifest or hard serving failure fails maintenance
and leaves the confirmed rollback in place. A slow check or a newer activation
raises a warning. Without `API_BASE_URL` the check is skipped.

Delete unreferenced build prefixes whose newest object is at least two days old:

```sh
gh workflow run maintenance.yml --ref main -f environment=staging -f model=gfs \
  -f action=cleanup
```

Cleanup enters its own outer queue (`cleanup-<env>-<model>`) and then acquires
the model's storage lock (`forecast-storage-<env>-<model>`) shared with
[forecast-model.yml](../.github/workflows/forecast-model.yml), so manual cleanup
never displaces a queued forecast in `forecast-<env>-<model>` and object
deletion never races active shard uploads or `publish()`. It first removes
historical pointer rows whose manifests are absent. A storage error preserves
the pointer; a missing latest manifest requires publication or verified rollback
before cleanup.

Measure what a model holds without deleting anything:

```sh
gh workflow run maintenance.yml --ref main -f environment=production -f model=rrfs \
  -f action=report
```

The job summary lists retained and unreferenced builds by part (`map-data`,
`raster` for PMTiles, `samples`, `profiles`, `inputs` for the hour-group
compute inputs, ...), what cleanup would delete, the series copies the next copy
keeps, and the copies it would delete, unfinished ones (no `index.json`) counted
apart. The receipt artifact holds the same numbers. `report` runs on its own
concurrency lock (`report-<env>-<model>`), so it never blocks or replaces a
queued forecast or cleanup. `pnpm capacity`
estimates one build before it runs; this report measures what is stored.

## Retire compatibility code

List the compatibility code retained builds still need, and when each can go:

```sh
pnpm release:matrix --api https://windy-av-api-production.jdorrance.workers.dev
```

Run it from the revision you will deploy, against staging and production. Each
row of [release-matrix.ts](../scripts/release-matrix.ts) names a capability,
its code, the retained builds that use it, the revision that wrote the newest
of them, and when its code can go. Code that runs on the device waits for
offline packs, which keep a build after the API drops it: a device row that no
retained build uses can go a stated number of days after it first reads so, so
note that date. Delete the code, the
[retained-writer fixtures](../tests/fixtures/retained-writers/README.md) only it
needed, and its date comment together, with the retained-writer test still
passing. Client request formats (version-1 route packs, older PWAs) leave no
trace in builds and need client counts first.

## Terrain data

Run the [Global terrain workflow](../.github/workflows/terrain.yml) from `main`
to import and verify the Copernicus GLO-90 catalog in R2. See the
[terrain guide](../apps/batch/src/terrain/README.md) for CLI commands and grid
preparations.

Production forecasts use the catalog pinned in the
[model workflow](../.github/workflows/forecast-model.yml). All configured weather models
use this catalog for whole-domain terrain preparation.

The Forecast workflow's `terrain-catalog-ref` input overrides the environment's
`TERRAIN_CATALOG_REF`, which overrides the production pin. For staging, set the
variable to the complete JSON reference in that environment's import artifact,
`terrain-catalog-ref.json`. The catalog and tiles must exist in the selected
environment's bucket. Configured whole-domain products require a catalog.
Catalog selection binds terrain preparation and cache validation; workers use
the frozen plan. Changes to source data, grid, coverage or preparation method
select a new terrain cache. Missing or corrupt assets fail the terrain step.

## Airspace data

The [Airspace workflow](../.github/workflows/airspace.yml) rebuilds openAIP airspace every Monday, and at the merge
of a build change, into a draft GitHub release `airspace-<date>-<run>`. Its notes list added, removed, changed and
rejected airspaces. A person publishes each draft after reading them; from 2027-01-13 the workflow publishes its own.
The repository secret `OPENAIP_API_KEY` checks each country export against the API's count. A run the shrink guard
stopped can be rerun from `main` with `accept-shrink` once its diff is checked. Publishing a release starts the
[deploy](../.github/workflows/deploy.yml), which verifies each archive's SHA-256 digest and tile count against its
`manifest-v<format>.json` ([airspace-release.ts](../scripts/airspace-release.ts)), serves the two newest verified
releases in the app's `TILE_FORMAT` at `/airspace/<tag>/` (the older for pages opened before the deploy; about 5,600
files each against Pages' 20,000), and builds the app with `VITE_AIRSPACE=<newest>`. Deploy fails closed when no
published release matches `TILE_FORMAT`, when the newest release lacks its manifest, or on any digest, format, or tile
count mismatch; a release over 21 days old warns. Publish a release built in the new `TILE_FORMAT` before deploying a
format bump. A page open across two
publishes, or across a `TILE_FORMAT` change, draws no airspace until it reloads. Rules and commands:
[airspace README](../apps/preview/src/features/airspace/README.md).

## Check a failure

```sh
gh run list --workflow forecast.yml --limit 5
gh run view RUN_ID --log-failed
```

Inspect the run's uploaded receipt artifacts:

- `publication.json`: records a committed pointer update.
- `failure.json`: reports `not-attempted`, `unconfirmed`, or `committed`. Resume
  `unconfirmed` runs with `resume-run-id`.
- `serving.json`: records live API verification, which runs right after commit.
  A check that ran out of time while its tries failed only on reach (timeouts,
  connections that never opened, the sample rate limit) records `slow` and ends
  the run green with a warning. Any other answer, a 5xx or a wrong build included, fails the run.
- `maintenance.json`: records cleanup or rollback status. Cleanup runs after the
  serving check, so its failure or slowness never hides whether the new build serves.

The hourly [health workflow](https://github.com/avlayers/av-layers/actions/workflows/health.yml)
checks each model enrolled in `monitoring.environments` for the selected
environment. An empty list leaves the model out of that check. A manual run
can still name it. Enroll `staging` after a validated staging publication, and
`production` after the production pointer exists. An enrolled model with no
publication fails the check.

Publication admission uses `freshness`. Ongoing health uses `monitoring` for
cycle age and remaining horizon. Exhausted valid times, expiry, and serving
failures stay independent of those thresholds. `warnings` lists findings that
do not fail the check: `outlook-missing` means the latest build has no point
frames after its map prefix although the model configures some (the GFS 7-day
outlook chips and the regional rail link disappear). The report records response cache
state, storage reads, Worker timings, and client JSON duration and retries. In
Actions, correlate `forecast-stage`,
`forecast-published`, and `forecast-failure` by model, build, run and attempt. A shard's
`forecast-stage` line splits its wall time in `phasesMs`: `acquireMs`,
`deriveMs`, `packMs`, `renderMs` and `uploadMs`.

Use the report and artifacts to choose a recovery action.

- **Upstream lag, shrinking horizon, or expiry:** publish a newer upstream cycle.
- **Serving integrity:** check Worker deployment and retained R2 build objects,
  or roll back to a verified retained build.
- **Publisher or maintenance failure:** inspect `publication.json`,
  `failure.json`, and `maintenance.json`; resume interrupted uploads or rerun
  `cleanup`.

Re-verify after recovery:

```sh
gh workflow run health.yml --ref main -f environment=staging -f model=gfs
gh run list --workflow health.yml --limit 5
```
