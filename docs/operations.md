# Operations

How staging and production run, as GitHub Actions workflows on `main`. When something breaks,
start with the [runbook](runbook.md).

## Deployments

- **App:** [windmark.app](https://www.windmark.app/) on Cloudflare Pages
- **API:** [`/docs`](https://api.windmark.app/docs) on its
  Worker
- **MCP:** [`mcp.windmark.app`](../apps/mcp/README.md)
- **Runs:** the [Actions history](https://github.com/avlayers/av-layers/actions)

## Publish a forecast

```sh
gh workflow run forecast.yml --ref main -f environment=staging -f model=all
gh workflow run forecast.yml --ref main -f environment=production -f model=gfs \
  -f cycle=2026-12-13T06:00:00Z
```

[av-clock](https://github.com/avlayers/av-clock) does this for production as soon as a
source is ready, and av-wrf [announces its own runs](extensions.md#publish-an-external-cycle).
`model=all` leaves out the WRF models.

- **Cycle:** without one, each model takes its latest complete run. A named cycle waits for
  late files, up to 25 min from NOAA and 40 min from the other weather services. A cycle that
  is already published skips, unless you add `-f allow-same-cycle=true`. Runs of one model
  queue in each environment.
- **Commit:** a build runs the commit that the environment serves, the later of the API's
  (`/healthz`) and the site's (its `build-deployment` marker), so that the API can read it. It
  takes the API's when the site cannot be read, fails when the two cannot be ordered, and waits
  up to 20 min for a deploy in flight. A fix to the forecast therefore runs
  once it is deployed. `-f ref=SHA` runs another commit of `main` at once. The plan's
  summary names the commit and its source: `healthz`, `site`, `input`, or `head` when the workflow
  files differ from those served.
- **Publication:** after every receipt checks out, the job probes the API with the new
  build, swaps the model's pointer and checks the live answer. If two fresh reads then find
  the same damaged content, it puts the previous build back. After any other failure, such
  as a missing file, the new build stays live: [roll back](#roll-back-or-clean-up) by hand.
  The run fails either way, and `recovery` in `serving.json` shows what was put back.
- **Blank lift:** a run whose lift map has no valid cell in any hour, and unavailable cells
  in some, fails before publication and the previous build stays live. A weather service
  has usually changed a field that lift reads.
- **Retry:** `gh run rerun RUN_ID --failed` keeps finished shards for 3 hours after the plan.
- **Retention:** a build serves for 2 days. The model's next publication then deletes it,
  and R2 whatever is left after 3. Terrain, coverage and pointers stay.

### Resume a build

If a run built its shards and then failed to publish:

```sh
gh workflow run forecast.yml --ref main -f environment=staging -f model=gfs \
  -f resume-run-id=RUN_ID
```

It publishes within the deadline of the original run, or finishes the checks of a build that
went live. The [producer recipe](../apps/batch/README.md#parallel-builds) must be the same;
otherwise start a new build. If publication stopped on a reader digest, deploy the API first.

## Files after publication

A published forecast starts `forecast-series.yml`, which derives the files below from it and
skips those that exist. Launch and XC files stay while the pointer retains their build.
Launch map hours, series copies and route inputs stay only for the build of the run, the live one, and the
newest of the others.

Until a file lands, its route answers 404. A run that fails, runs out of time, or gives way
to newer runs leaves files missing, and so can a rollback. `health.yml` warns on any live
build over 2 h old that lacks its launch file, XC file or series copy, with the command to
repair it. Start it again for the build that
is live, or name another with `-f build-id=BUILD_ID`:

```sh
gh workflow run forecast-series.yml --ref main -f environment=production -f model=gfs
```

After you retire a model, delete its folder under each of `series/v1/`, `launches/v1/`, `launch-hours/v1/`,
`xc/v1/` and `route-weather/v4/` (along with any remaining `route-weather/v3/`, `v2/` or `v1/` folders).

### Series copy

The map data again, ordered by time, so that an offline download reads up to 12 hours of a
tile at once. Native wind and sea-level pressure, which only the online map reads, are left out.

### Launch file

The stars, wind, lift and hazard inputs of every named launch for the whole run. To withdraw
one, delete it. Cached tiles can last until the build expires, or until a
[flush](#withdraw-a-build).

The same pass reads the profiles and samples of the map's launch marks. It writes a
[companion](../packages/records/src/launch-hour.ts) per map frame after the launch history.
The API serves each as soon as it lands. A final `{sites}.json` lists the frames,
empty for a build outside the copy budget. It tells the next job to skip that catalogue.
To retry a damaged copy, remove the index and damaged frames, then run
`forecast-series.yml` for that build. A missing tile, a cell mismatch, or a tile larger
than a profile page leaves the map on individual point reads.

Production also keeps each launch file with its manifest under `history/v1/`, so a past day
can be read after its build is gone. The API serves all of it, a UTC month a request. Nothing prunes the
history, which grows by about 0.2 GB a day (estimated). A run whose launch file was never
written has none, so start the job again before the build expires.

To withdraw a run from the history:

1. Write an empty `history/v1/{model}/{buildId}.withdrawn`. The API stops serving the run
   within the hour.
2. Delete its `.json.gz`, and after the next run of the job its `.bin`.

### XC file

The Open and Closed-circuit reach over the whole model, for every daylight hour and four
wings, around the newest [airspace](#airspace-data).

The forecast run writes it in a job of its own while the build publishes, so that it is there
when the build goes live. Publication never waits for that job and passes if it fails, but the
run ends with it, and so the other files start no sooner. The job after publication writes what
is missing, and prunes.

Both jobs also write compact inputs for suggested tasks to `route-weather/v4/`, and the later one
drains older `route-weather/v3/`, `v2/` and `v1/` copies. A build whose XC file was written
before `v4` keeps its `v3` copy, so the map and the suggestions mostly follow one airspace rule.
Until those builds expire, up to 2 days after 31 Dec 2026, their suggestions take the new rule
where they have no `v3` copy (a slower read, or a `v4` copy written beside the old XC file). If a
job reports `unsupported layout` or `unsupported inputs`, it wrote no copy: check the model's
grid, horizon, fields and terrain. `AV_ROUTE_WEATHER` lists the models whose copies the API reads,
`*` for all. Clear it to go back to the slower readers. After a wrong answer, also raise the
number in `route-estimate-v…`, the cache key of the API.

After a deploy that raises the version of the folder, new builds get the new copy from their own
jobs. Leave `v4` to them: a copy started by hand beside an older XC file follows another airspace
rule than the map. For a later version, to give live builds one sooner:

1. Start the job for each live build that has no copy yet, a few models at a time.
2. Read `routeWeather` in the job's summary. A new copy reports its objects and bytes.
3. After a minute, ask `/route-estimate` for a daylight hour nobody has asked for.
   `X-Av-Response-Cache` says `miss`, and `Server-Timing` lists `route-weather`. If it does not,
   ask once more on its own before you repeat the job: a busy Worker takes a slower reader.

### Lift map delivery

The app draws lift from map data on the GPU, and on the CPU if a shader fails. The Worker
logs `lift-raster-fallback` with scope `device` for the first failure and `cpu` when neither
draws.

## Deploy the API and clients

```sh
gh workflow run deploy.yml --ref main -f environment=staging
```

A push to `main` deploys production, one run at a time. A run that `main` has moved past still
deploys, unless production already serves its commit or a later one.

1. CI runs. The job fetches [airspace](#airspace-data), builds both web apps, and copies hashed
   `/assets/*` files from up to 3 prior live releases into the upload (tracked in root
   `assets-manifest.json`, capped at the 20,000-file Pages limit) so open and cached pages keep
   loading across the switch.
2. If `VITE_SATELLITE_TILES` is set, the [imagery Worker](../apps/tiles/README.md) goes first.
   A failure rolls it back and stops the deploy.
3. The built app and the live app are checked in Chromium against the API that is live. If the
   live app already fails there, the deploy warns and skips the later checks of the old app.
4. The API deploys and has to serve every model that it served before. After a failed check
   it tries once more, then rolls back. When the live Worker already runs the same bundle,
   config and airspace (its `AV_API_CODE`) and is the newest upload, it stays, so its Workers Cache stays warm (#2529),
   and only the Pages checks run. `/healthz` and the catalog then name the release that last
   changed the API; forecast builds and this supersede check also read the site's marker. A
   dashboard edit of the Worker lasts until the next release that changes the API.
5. The live app is checked against the new API when it passed step 3.
6. The upload is staged to the `prewarm` preview branch and checked (`/`, `/launches`, `/v1/`, `/v2/`
   and every chunk their modules reference) so all content-hashed files exist at the edge before
   production switches. Pages is then promoted to `main` and checked again while a 1 s poller
   watches `/`, `/v1/` and `/v2/` and their `/assets/*` files through the switch. A failure restores
   Pages, then the API. If Pages cannot be restored, the new API stays.
7. The [MCP Worker](../apps/mcp/README.md#deploy) deploys and answers test calls. A failure
   rolls it back where possible and leaves the rest in place.

When the live API is down or the live page has no build marker, run `deploy.yml` manually with
`-f repair=true` to skip pre-deploy checks against the live API and app while keeping verification
of the new Worker and Pages.

Production builds add the Cloudflare Web Analytics script (`AV_WEB_ANALYTICS=1`,
`scripts/analytics.ts`) with `"spa": false` to `/`, `/v2/`, and named launch pages. Keep
Cloudflare's automatic Web Analytics injection turned off for the `windmark.app` zone in the
Cloudflare dashboard so each page load counts once.

In production a fault opens an issue for the pusher, and the next good deploy closes it:

| Issue | Fault |
| --- | --- |
| `fix(api-ops): main deploy failing` | The deploy failed |
| `fix(airspace): deploy serving stale airspace` | The airspace is over 21 days old, or older than the newest release |
| `fix(web): deploy without v2` | [v2](swap.md) is missing |
| `fix(api-ops): MCP deploy failing` | The MCP Worker failed |

## Roll back or clean up

```sh
gh workflow run maintenance.yml --ref main -f environment=staging -f model=gfs \
  -f action=rollback -f build-id=RETAINED_BUILD_ID
```

- **`rollback`** points a model back at a retained build that has at least 10 min of map hours
  left. It does not wait for a forecast in flight, which can publish over it. Open tabs learn
  of it when they next look. `maintenance.json` has the outcome.
- **`cleanup`** deletes builds that nothing references and that are at least 2 days old. If a
  forecast reports **Forecast cleanup failed**, run only this. If the manifest of the latest
  build is missing, publish or roll back first.
- **`report`** measures storage by build and kind of file.
  [Cost allocation](research/costs.md) shows how to split the bill;
  the real costs are open in [#1032](https://github.com/avlayers/av-layers/issues/1032).

### Withdraw a build

The API stops admitting a build within 15 s of it leaving the pointer's retained list. Its map
data, series, launches, XC tiles and route packs are answered by Workers Cache without the Worker
for up to a day, and only a new Worker version starts without them. So after the pointer changes,
wait 25 s and until no `deploy.yml` run is in progress or queued (`gh run list --workflow deploy.yml`),
then deploy the same code as a new version, with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set:

```sh
cd apps/api && date +%s | pnpm exec wrangler secret put AV_CACHE_FLUSH --env production
```

The API never reads `AV_CACHE_FLUSH`. If Wrangler says the latest version is not deployed, the last
deploy was rolled back: deploying a fix makes the new version. A `wrangler rollback` returns to a
version whose cache can still hold the build; the next deploy makes a new version, because a Worker
rolled back past a newer upload is never kept. A `rollback` of the pointer needs no flush: the build
stays retained, and open tabs move to the new pointer.

## Check a failure

```sh
gh run list --workflow forecast.yml --limit 5
gh run view RUN_ID --log-failed
gh workflow run health.yml --ref main -f environment=production -f model=gfs
```

A forecast run uploads its receipts:

| File | Says |
| --- | --- |
| `publication.json` | What the pointer changed to |
| `failure.json` | `not-attempted`, `committed`, or `unconfirmed`: [resume it](#resume-a-build) |
| `serving.json` | Whether the live API serves the build. `slow` only warns |
| `maintenance.json` | How cleanup or rollback ended |

The logs of a run share its model, build, run and attempt, in `forecast-stage`,
`forecast-published` and `forecast-failure`.

`health.yml` checks each model that has `monitoring.environments` against its thresholds. A
model's check also fails on any failed API request, more than two repeated requests, or an
answer slower than 5 s (15 s for a profile), even when it got its answers: the limits are
`CLIENT_LIMITS` in `scripts/monitor-health.ts`. It probes MCP, and opens `/` (with `/launches`)
and `/v2/` in a browser against the live API. The browser check catches a page that fails to
start, cannot read the API, or draws no time bar; it leaves WebGL canvas pixels unchecked and
retries once before failing. Pass `-f origin=URL` on a manual run to check another origin
without opening or closing production issues.

In production a red health run opens or comments on one issue via `scripts/track-issue.sh` and
closes it on the next full green run:

| Issue | Fault |
| --- | --- |
| `fix(api-ops): production check failing` | The public site check or API serving check failed |
| `fix(api-ops): forecast model stale` | One or more enrolled models exceeded freshness or horizon limits |

`health.yml` keeps an hourly cron schedule as a fallback (GitHub starts about four runs a day,
December 2026); start it manually for a current answer.

## Forecast archive

[`@av/archive`](../apps/archive/README.md) keeps what outlives the builds in buckets of its
own, in the [archive format](data.md#historical-archive-format-windy-av-archive).
`forecast-archive.yml` runs after each forecast and each rollback, and hourly in production,
which GitHub often skips.

Each run records new publications, then archives builds within 35 min, those closest to
expiry first. `summary.json` lists the builds it put off or lost.

To run it by hand:

```sh
gh workflow run forecast-archive.yml --ref main -f environment=production -f models=gfs
```

`-f extract-profiles=true` also keeps native profiles.

## Terrain data

Run `terrain.yml` to [import a dataset](../apps/batch/src/terrain/README.md#import-a-dataset).
A forecast uses the catalog of its `terrain-catalog-ref` input, else the environment's
`TERRAIN_CATALOG_REF`, else the one pinned for production in its workflow.

## Ridge tiles

Run `ridge.yml` to build the terrain behind ridge lift, and follow the
[release steps](../apps/batch/src/ridge/README.md#close-up-response). Each web app pins the
release it shows: v1 in `RIDGE_BUILD` and `RIDGE_DETAIL_BUILD`, v2 in `RELEASE` of its feed.

## Airspace data

`airspace.yml` rebuilds the [tiles](../apps/preview/src/features/airspace/README.md) every
Monday into a draft release. From 2027-01-04 it publishes them itself. If it stops because
airspace shrank, review the loss, then run it with `-f accept-shrink=true`.

Publishing a release starts a deploy. A deploy serves the newest release that passes its
checks in the current tile format, keeps a second one staged, and writes 302 rules in
`_redirects` from earlier published releases in the same format to the current one. The build
also writes 302 rules from prior compatible launch catalogue versions recorded by `pnpm sites:build`
in `packages/client/src/site-version.ts` (clear `SITE_PRIOR_VERSIONS` on a format break). The
deploy fails if no airspace release qualifies, or if `_redirects` passes Cloudflare Pages' 100
dynamic-rule limit. Publish a release in the new format before deploying a change of format.

## Set up an environment

Give the repository the secrets `CLOUDFLARE_ACCOUNT_ID` and `OPENAIP_API_KEY`, and create
protected GitHub environments `staging` and `production` with:

| Secret | Access |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Workers Scripts Edit, Pages Edit, R2 bucket config read |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Object Read & Write on its bucket |
| `R2_ARCHIVE_ACCESS_KEY_ID`, `R2_ARCHIVE_SECRET_ACCESS_KEY` | Read Only on its bucket, Read & Write on its archive bucket |
| `FORECAST_SHARD_CREDENTIAL_KEY` | 32 bytes in hex, its own per environment |

The variables are `API_BASE_URL`, `PAGES_PROJECT_NAME` and optionally `VITE_SATELLITE_TILES`.
Staging also needs `TERRAIN_CATALOG_REF`, from its own [import](#terrain-data). The [imagery Worker](../apps/tiles/README.md#environment-presets)
has more secrets.

Then create the storage and the Pages project. Production has the same with its own names:

```sh
pnpm exec wrangler r2 bucket create windy-av-layer-staging
pnpm exec wrangler r2 bucket dev-url disable windy-av-layer-staging
pnpm exec wrangler r2 bucket lock add windy-av-layer-staging forecast-builds builds/ --retention-days 2
pnpm exec wrangler r2 bucket lifecycle add windy-av-layer-staging forecast-build-expiry builds/ --expire-days 3
pnpm exec wrangler r2 bucket lifecycle add windy-av-layer-staging terrain-checkpoint-expiry terrain/checkpoints/ --expire-days 7
pnpm exec wrangler r2 bucket lifecycle add windy-av-layer-staging publication-probe-expiry publication-probes/ --expire-days 1
pnpm exec wrangler r2 bucket create windy-av-archive-staging
pnpm exec wrangler r2 bucket dev-url disable windy-av-archive-staging
pnpm exec wrangler pages project create windy-av-preview-staging --production-branch main
```

Keep the bucket lock on. No forecast starts without it. Deploy before the first forecast,
which needs the API's reader.

`pnpm operations --help` lists the commands behind the workflows and their variables.

## Retire compatibility code

```sh
pnpm release:matrix --api https://api.windmark.app
```

Run it from the candidate revision against staging and production. It lists each branch that
reads an older format, the builds that still need it, and when it can go. Code on devices
waits for offline packs to expire, and stays while the first kept run of a model, which serves
its past days, still needs it. Delete the branch, its
[fixtures](../tests/fixtures/retained-writers/README.md) and its date comment together.
