# Runbook

What to do when something breaks in production. Details live in
[operations](operations.md).

## The app is broken after a deploy

Every push to `main` deploys the API and the app, and the deploy refuses an
older commit. To go back:

1. Revert the bad commit on `main` (`git revert`, push, or a revert PR). That
   redeploys both.
2. If the app can't wait for that, open Cloudflare **Workers & Pages → the Pages
   project → Deployments**, and choose **Rollback** on the last good deployment.
   The next push to `main` deploys over it.
3. If only the API is bad, roll the Worker back from `apps/api`, with
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set:

   ```sh
   pnpm exec wrangler deployments list --env production
   pnpm exec wrangler rollback VERSION_ID --env production
   ```

   The deploy job already does this when its own checks fail. An API rolled
   back to a different reader digest makes every forecast publish fail until
   `main` deploys again ([resume a build](operations.md#resume-a-build)), and
   rolling back only one of the app and the API can leave them out of step, so
   prefer a revert.

## Offline packs or the service worker misbehave

As a last resort, set `apps/preview/public/sw-off.json` to `{"off": true}` and
push to `main`. Every device stops the worker, **deletes its offline packs**
(a pilot in the field loses their saved forecasts) and stops storing new ones
([decision 0006](decisions/0006-service-worker.md)). Set it back to
`{"off": false}` once fixed.

## A model is stale or missing

1. Check the run: `gh run list --workflow forecast.yml --limit 10`, then
   `gh run view RUN_ID --log-failed` ([check a failure](operations.md#check-a-failure)).
2. Rerun the cycle by hand, with the cycle in exactly this form
   ([publish a forecast](operations.md#publish-a-forecast)):

   ```sh
   gh workflow run forecast.yml --ref main -f environment=production -f model=gfs \
     -f cycle=2026-12-13T06:00:00Z
   ```

3. If the run's `failure.json` says `unconfirmed` (it can't tell whether the
   pointer moved), resume it with the same environment and model
   ([resume a build](operations.md#resume-a-build)):

   ```sh
   gh workflow run forecast.yml --ref main -f environment=production -f model=gfs \
     -f resume-run-id=RUN_ID
   ```

4. If av-clock is down, dispatch each model this way until it is back. A build
   expires two days after it was made, and a model's map hours can run out
   sooner (about a day for a 24-hour model), so a stopped clock shows within a
   day.

## A bad forecast was published

List the retained builds and read a build's last map hour:

```sh
curl -s https://API/v1/models/gfs/runs
curl -s https://API/v1/models/gfs/runs/BUILD_ID \
  | jq -r '.frames[(.mapFrameCount // (.frames | length)) - 1].validTime'
```

Point the model back at one that still has at least 10 minutes of map hours
ahead
([roll back](operations.md#roll-back-or-clean-up)):

```sh
gh workflow run maintenance.yml --ref main -f environment=production -f model=gfs \
  -f action=rollback -f build-id=RETAINED_BUILD_ID
```

Then check that the maintenance run finished: a forecast dispatched meanwhile
can displace it. The next scheduled cycle publishes over the rollback, so if
code caused the bad forecast, revert it first.

## Launch weeks

Merge fixes only for a few days around each announcement.
