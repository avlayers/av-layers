# Runbook

What to do when something breaks in production. Details live in
[operations](operations.md).

## The app is broken after a deploy

Check the [deploy summary](operations.md#deploy-the-api-and-clients) for the
live Worker and Pages versions. If the failed release is still serving, roll
back the affected components.

1. Revert the bad commit on `main` (`git revert`, push, or a revert PR). That
   redeploys both.
2. If the app can't wait for that, open Cloudflare **Workers & Pages → the Pages
   project → Deployments**, and choose **Rollback** on the last good deployment.
   The next Deploy run on `main` replaces it: a push, a manual dispatch or an
   airspace release (automatic on Mondays from 2027-01-13). Merge the revert
   before then.
3. If only the API is bad, roll the Worker back from `apps/api`, with
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set:

   ```sh
   pnpm exec wrangler deployments list --env production
   pnpm exec wrangler rollback VERSION_ID --env production
   ```

   The deploy job already does this when its own checks fail. New forecasts
   build at the commit the API serves
   ([revision](operations.md#publish-a-forecast)); a build planned before the
   rollback against another reader digest fails to publish, so dispatch it
   again. Rolling back only one of the app and the API can leave them
   out of step, so prefer a revert.

The service worker serves the cached map shell first. Once the replacement
downloads, reload with other app windows hidden or close all tabs and reopen.
[Installed apps and pack holders](decisions/0006-service-worker.md#shell-precaching-and-registration)
also adopt waiting updates at startup or while hidden.

## A deploy can't go green

1. For a flaky check, `gh run rerun RUN_ID --failed` reruns failed jobs
   and their dependants. For a failed deploy alone, it reuses successful CI.
2. A check red for a reason the urgent fix doesn't touch: merge the fix with
   that check skipped (`it.skip` and an issue), so the deploy keeps its own
   probes and automatic rollback. Restore the check after.
3. Nothing can merge: roll back as in [the app is broken after a
   deploy](#the-app-is-broken-after-a-deploy).

## Offline packs or the service worker misbehave

As a last resort, set `apps/preview/public/sw-off.json` to `{"off": true}` and
deploy it. On navigation, a worker that reads the switch **deletes its
offline packs**, clears its caches and unregisters. Devices offline during
the incident keep their packs until they reach the switch. The app checks
before downloading ([decision 0006](decisions/0006-service-worker.md)).
Redeploy with `{"off": false}` once fixed.

## A model is stale or missing

1. Check the run: `gh run list --workflow forecast.yml --limit 10`, then
   `gh run view RUN_ID --log-failed` ([check a failure](operations.md#check-a-failure)).
2. If the run's `failure.json` says `unconfirmed` (it can't tell whether the
   pointer moved), resume it with the same environment and model
   ([resume a build](operations.md#resume-a-build)). Add
   `-f allow-same-cycle=true` if the run had it:

   ```sh
   gh workflow run forecast.yml --ref main -f environment=production -f model=gfs \
     -f resume-run-id=RUN_ID
   ```

3. For a fresh dispatch, supply the affected UTC cycle or omit `cycle` to
   [discover the latest](operations.md#publish-a-forecast).

   ```sh
   gh workflow run forecast.yml --ref main -f environment=production -f model=gfs \
     -f cycle=2026-12-13T06:00:00Z
   ```

4. A WRF model (`av-wrf`, `wrf-va-1km`, `wrf-nz-alps-1p5km`) arrives from
   av-wrf. If av-wrf published but the ingest run here failed, dispatch the
   ingest again:

   ```sh
   gh workflow run forecast.yml --ref main -f environment=production -f model=av-wrf \
     -f cycle=2026-12-18T00:00:00Z
   ```

   If the av-wrf run itself failed, rerun the solve there (it dispatches the
   ingest when it publishes):

   ```sh
   gh workflow run forecast.yml -R avlayers/av-wrf -f product_id=wrf-armenia-3km \
     -f cycle=2026-12-18T00:00:00Z
   ```

5. If av-clock is down, dispatch the non-WRF models (`model=all`) until it
   returns. Dispatch [health checks](operations.md#check-a-failure) for cycle age
   and remaining map hours. A build
   expires two days after it was made.

6. If the model is current but its launch list, XC reach or multi-hour
   downloads are missing, the Forecast series run failed or is still going
   ([launch file](operations.md#launch-file), [XC file](operations.md#xc-file)).
   Dispatch it again; it skips files already written:

   ```sh
   gh run list --workflow forecast-series.yml --limit 10
   gh workflow run forecast-series.yml --ref main -f environment=production -f model=gfs
   ```

## A forecast refuses the deployed API

Plan or publish fails with `The deployed API reads MODEL builds differently
from this publisher`: a pinned `ref` the API doesn't serve, a fallback to the
dispatched commit (plan summary `source: head`), or a deploy or rollback that
changed the reader while the build ran.

```sh
gh run list --workflow deploy.yml --limit 3
curl -s https://windy-av-api-production.jdorrance.workers.dev/healthz | jq -r .deploymentId
git rev-parse origin/main
```

Once the deploy is green, rerun a plan failure with
`gh run rerun RUN_ID --failed`; it resolves the served commit again. A publish
failure repeats its build's commit on rerun: dispatch the cycle again as in [a
model is stale or missing](#a-model-is-stale-or-missing). If the deploy failed,
fix it first.

Plan fails with `whose Deploy has not passed`: the dispatched commit changed
the forecast YAML and its own Deploy is red or still running. Once that Deploy
is green, rerun as above; to run the commit anyway, dispatch with
`-f ref=SHA`.

## Every model fails after a merge

Every model's shards fail within minutes with the same error, for example
`Shard storage cannot read this key`, and av-clock's rerun fails again: a
merge broke the forecast code. `gh run rerun` repeats the broken commit.

1. Find the merge: `gh run view RUN_ID --log-failed`, then
   `git log --oneline origin/main -- apps/batch packages/contracts scripts`.
2. Revert it, or fix forward, and wait for the deploy.
3. Dispatch every model fresh; `model=all` takes each model's latest cycle.
   A cycle older than the published one is refused, so skip it. Dispatch each
   WRF model one at a time as in [a model is stale or
   missing](#a-model-is-stale-or-missing).

   ```sh
   gh workflow run forecast.yml --ref main -f environment=production -f model=all
   ```

## A bad forecast was published

List the retained builds and read a build's last map hour:

```sh
api=https://windy-av-api-production.jdorrance.workers.dev
curl -s "$api/v1/models/gfs/runs"
curl -s "$api/v1/models/gfs/runs/BUILD_ID" \
  | jq -r '.frames[(.mapFrameCount // (.frames | length)) - 1].validTime'
```

Point the model back at one that still has at least 10 minutes of map hours
ahead ([roll back](operations.md#roll-back-or-clean-up)):

```sh
gh workflow run maintenance.yml --ref main -f environment=production -f model=gfs \
  -f action=rollback -f build-id=RETAINED_BUILD_ID
```

Then check that the maintenance run finished. The next newer cycle publishes
over the rollback, so if code caused the bad forecast, revert it before then.
To rebuild the withdrawn cycle once the fix is deployed, dispatch it with
`-f cycle=CYCLE -f allow-same-cycle=true`; without that flag the run skips and
stays green.

## Launch weeks

Merge fixes only for a few days around each announcement.
