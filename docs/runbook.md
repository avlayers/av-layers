# Runbook

What to do when something breaks in production. Details live in
[operations](operations.md).

## The app is broken after a deploy

Every push to `main` deploys, and the deploy refuses an older commit. To go back:

1. Revert the bad commit on `main` (`git revert`, push, or a revert PR). That
   redeploys the API and the app.
2. If the app can't wait for that, open Cloudflare **Workers & Pages → the Pages
   project → Deployments**, and choose **Rollback** on the last good deployment.
   The next push to `main` deploys over it.
3. If only the API is bad, roll the Worker back from `apps/api`:
   `pnpm exec wrangler rollback --env production`, with `CLOUDFLARE_API_TOKEN`
   and `CLOUDFLARE_ACCOUNT_ID` set. The deploy job already does this when its
   own checks fail.

## Offline packs or the service worker misbehave

Set `apps/preview/public/sw-off.json` to `{"off": true}` and deploy. Devices
stop the worker, delete their packs and stop storing new ones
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

3. A run that failed after committing reports `unconfirmed` in `failure.json`:
   resume it with `-f resume-run-id=RUN_ID` ([resume a build](operations.md#resume-a-build)).
4. If av-clock is down, dispatch each model this way until it is back. Builds
   expire 46–52 hours after their cycle, so a model disappears about two days
   after its last good run.

## A bad forecast was published

Point the model back at a retained build that still has 10 minutes of map ahead
([roll back](operations.md#roll-back-or-clean-up)), then check that the
maintenance run finished: a forecast dispatched meanwhile can replace it.

```sh
gh workflow run maintenance.yml --ref main -f environment=production -f model=gfs \
  -f action=rollback -f build-id=RETAINED_BUILD_ID
```

## Launch weeks

Merge fixes only for a few days around each announcement.
