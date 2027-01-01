# Runbook

What to do when production breaks. [Operations](operations.md) has the details.

## The app is broken after a deploy

Between deploys, `health.yml` opens `fix(api-ops): production check failing` when `/` or `/v2/`
fails to start, cannot read the API, or draws no time bar, when API serving probes fail, or when
a [layer is empty](#a-layer-is-empty).

The summary of the deploy run names the Worker and Pages versions `before` and `after` it.

1. If the app can't wait, or the live API is down, open Cloudflare
   **Workers & Pages → the Pages project → Deployments** and choose **Rollback** on the last good
   one. The next Deploy run replaces it, from a push, by hand, or by an
   [airspace release](operations.md#airspace-data), so merge the revert after.
2. If only the API is bad and its deploy has not
   [rolled it back](operations.md#deploy-the-api-and-clients), roll the Worker back from
   `apps/api`, with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set:

   ```sh
   pnpm exec wrangler deployments list --env production
   pnpm exec wrangler rollback VERSION_ID --env production
   ```

   This can leave the app and the API out of step. A forecast build that was planned before it
   may be [refused](#a-forecast-refuses-the-deployed-api).
3. Revert the bad commit on `main`. That redeploys the app, and the API unless it already runs
   that code. When the live
   API is down or the live page has no build marker, run the deploy manually with `repair=true`:

   ```sh
   gh workflow run deploy.yml --ref main -f environment=production -f repair=true
   ```

A browser shows the shell it has first, and takes the new one at the next start, or while the app
is hidden. To see it now, close every tab and open the app again
([how](decisions/0006-service-worker.md#shell-precaching-and-registration)).

## A deploy can't go green

1. A flaky check: `gh run rerun RUN_ID --failed`.
2. A check that is red for a reason the urgent fix doesn't touch: merge the fix with that check
   skipped (`it.skip` and an issue), and restore it after. The deploy keeps its own checks and
   rollback.
3. The live API is down or the live page has no build marker: run `deploy.yml` with
   `-f repair=true`.
4. Nothing can merge: [roll back](#the-app-is-broken-after-a-deploy).

## Offline packs or the service worker misbehave

As a last resort, set `apps/preview/public/sw-off.json` to `{"off": true}` and deploy. Each
service worker that reads it **deletes its offline packs**, clears its caches and unregisters.
A device that is offline keeps its packs until it reaches the switch. Deploy `{"off": false}`
once the fault is fixed.

## A layer is empty

`health.yml` opens `fix(api-ops): production check failing`, and the run log of `health` names
the model and layer: `empty-layer: precip-rate has no data in 72 of 72 frames`. The app and the
API are fine, so do not roll them back. A weather service has usually sent that field with every
value missing; find it in that model's latest run ([receipts](operations.md#check-a-failure)).
The build stays live, and the next good run clears the finding.

## A model is stale or missing

In production, `health.yml` tracks stale enrolled models in `fix(api-ops): forecast model stale`
and closes it on the next full green run.

1. Find the run and its error ([receipts](operations.md#check-a-failure)):

   ```sh
   gh run list --workflow forecast.yml --limit 10
   gh run view RUN_ID --log-failed
   ```

2. If its `failure.json` says `unconfirmed`, [resume it](operations.md#resume-a-build), with
   `-f allow-same-cycle=true` if the run had it:

   ```sh
   gh workflow run forecast.yml --ref main -f environment=production -f model=gfs \
     -f resume-run-id=RUN_ID
   ```

3. Otherwise start a new build, also for a WRF model that av-wrf has published. Without `cycle` it
   takes the latest:

   ```sh
   gh workflow run forecast.yml --ref main -f environment=production -f model=gfs \
     -f cycle=2026-12-13T06:00:00Z
   ```

4. If the run in av-wrf failed, repeat that one. It starts the build here when it publishes:

   ```sh
   gh workflow run forecast.yml -R avlayers/av-wrf -f product_id=wrf-armenia-3km \
     -f cycle=2026-12-18T00:00:00Z
   ```

5. If av-clock is down, start `model=all` by hand until it is back, before the last builds
   [expire](operations.md#publish-a-forecast).

If the model is current but its launch list, XC reach or multi-hour downloads are missing, the
job for the [files after publication](operations.md#files-after-publication) failed or is still
running. Start it again.

## A forecast refuses the deployed API

`The deployed API reads MODEL builds differently from this publisher`: the build runs a commit
whose reader differs from the one in production. Either `ref` pinned it, the plan fell back to
`head`, or a deploy or rollback came in between. Compare the two:

```sh
gh run list --workflow deploy.yml --limit 3
curl -s https://api.windmark.app/healthz | jq -r .deploymentId
git rev-parse origin/main
```

`whose Deploy has not passed`: the commit changed the forecast workflow, and its deploy is red or
still running.

Once the deploy is green:

- If the plan failed, `gh run rerun RUN_ID --failed` looks up the served commit again.
- If the publication failed, a rerun would repeat the old commit, so
  [start a new build](#a-model-is-stale-or-missing).

To run a commit before its deploy has passed, add `-f ref=SHA`.

## Every model fails after a merge

All shards fail within minutes with one error, such as `Shard storage cannot read this key`, and
the rerun by av-clock fails too. `gh run rerun` would repeat the broken commit.

1. Find the merge:

   ```sh
   gh run view RUN_ID --log-failed
   git log --oneline origin/main -- apps/batch packages/contracts packages/records scripts
   ```

2. Revert or fix it, and wait for the deploy.
3. Start `model=all`, then [each WRF model](#a-model-is-stale-or-missing). A cycle older than the
   published one is refused, so skip it.

## A bad forecast was published

List the builds and see when the map of one ends:

```sh
api=https://api.windmark.app
curl -s "$api/v1/models/gfs/runs"
curl -s "$api/v1/models/gfs/runs/BUILD_ID" \
  | jq -r '.frames[(.mapFrameCount // (.frames | length)) - 1].validTime'
```

Go back to one with at least 10 minutes left, and see that the run finishes:

```sh
gh workflow run maintenance.yml --ref main -f environment=production -f model=gfs \
  -f action=rollback -f build-id=RETAINED_BUILD_ID
```

The next newer cycle publishes over it, so if code caused the fault, revert that before then. To
build the withdrawn cycle again after the fix, [start a new build](#a-model-is-stale-or-missing)
with `-f cycle=CYCLE -f allow-same-cycle=true`. Without the flag the run skips and stays green.

## A Cloudflare spend alert arrives

Two alerts email the owner at 80% and 100% of the threshold: the Workers spend alert
(configured in alert-only mode via the `cf` CLI `--action notification`, as the dashboard form
saves a blocking limit; see
[Cloudflare spend management](https://developers.cloudflare.com/billing/manage/spend-management/cli/))
and the account-wide budget alert (**Manage Account → Billing → Billable Usage**, which covers all
usage-based products). Keep Workers spend management in alert-only mode; blocking mode cuts off
every Worker with error 1103 and removes the forecast for every pilot at once.

1. Open the Cloudflare dashboard to identify the Worker and route driving usage.
2. Switch off features in this order until usage drops. Each change takes effect after a deploy:
   1. **Satellite imagery:** delete `VITE_SATELLITE_TILES` from the `production` GitHub
      environment variables and run `deploy.yml` (`environment=production`). To switch back on,
      restore `VITE_SATELLITE_TILES` and run `deploy.yml`.
   2. **MCP:** set `AV_MCP_MONTHLY_UNITS` and `AV_MCP_DAILY_UNITS` in
      `apps/mcp/wrangler.json` (`env.production.vars`) to `1334` — the minimum `config()` accepts
      ([`apps/mcp/src/config.ts`](../apps/mcp/src/config.ts); `0` returns 503 and fails the deploy
      check) — and deploy. To switch back on, revert the commit and deploy.
   3. **Task search:** lower `limit` on `ESTIMATE_RATE_LIMITER` in `apps/api/wrangler.json`
      (`env.production.ratelimits`) and deploy. To switch back on, revert the commit and deploy.

## Launch weeks

For a few days around an announcement, merge only fixes.
