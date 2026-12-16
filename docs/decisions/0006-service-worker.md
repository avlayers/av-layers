# 0006. A service worker serves the app shell and held forecast builds on devices that hold a pack

**Status:** accepted, 2026-12-04

## Context

Pilots open the map at launches with little or no signal. The app must start
and draw forecasts it already downloaded while every feature keeps requesting
the same URLs through the same client.

[vite-plugin-pwa](https://vite-pwa-org.netlify.app/) adds ~265 packages via
`workbox-build`, and its file globbing returns nothing under this repository's
patched `minimatch` override.

## Decision

### Shell precaching and registration

- [sw.ts](../../apps/preview/src/sw/sw.ts) is the only service worker;
  `workbox-precaching` installs, versions, and serves the shell.
- The `serviceWorker` plugin in [vite.config.ts](../../apps/preview/vite.config.ts)
  builds both map and launch pages before emitting the worker, precaching both
  HTML shells, manifest, icons, and each reachable hashed asset once.
- Shell and hashed assets serve precache-first (falling back to network on a
  miss) so each worker serves `index.html` matched to its hashed chunks.
- Only devices with a pack or the installed app run the worker
  ([worker-control.ts](../../apps/preview/src/features/packs/worker-control.ts)):
  it registers on first download (or after first forecast on return visits) and
  unregisters when the last pack is removed outside the installed app. First
  visits in a regular browser tab skip registration.
- Waiting updates activate on a fresh navigation or once all app windows hide;
  first installs claim open pages without reloading.

### Routing, timeouts, and held runs

- **Held builds & assets**: the worker serves API requests for held runs
  ([held.ts](../../apps/preview/src/sw/held.ts)) and basemap, terrain, font, and
  launch requests for URLs stored by a pack. Downloads bypass the worker.
- **Stale / offline fallback**: `/v1/catalog` and `latest` try network first and
  fall back to device storage on failure or > 3 s. Stored terrain tiles fall
  back after 3 s or 5xx (holding stored terrain for 30 s on slow links). A
  failed or stalled host is marked down for 30 s. Requests missing from a held
  run go to network untimed (404 when offline).
- **Run selection**: each model serves the newest run held by all packs of that
  model (or the run most packs hold), keeping that run beside each pack's newest.
- **404 & launch pages**: `/404.html` makes Cloudflare Pages return 404 for
  missing files so precache installs fail cleanly during deploys. Launch
  directory and detail navigations try network first and fall back to precached
  `launches.html` (resolving downloaded slugs from the pack before the catalog).

### Kill switch and boundaries

- Setting `/sw-off.json` to `{"off": true}` makes the worker (checked 2 s after
  load) and page (checked before downloads/refreshes) delete packs, clear
  caches/IndexedDB, and unregister. A broken worker can be replaced by deploying
  an unregistering `sw.js`.
- Only `apps/preview/src/sw` and `apps/preview/src/features/packs` may access
  `caches`, `indexedDB`, or `navigator.serviceWorker` (enforced by `pnpm lint`).

## Consequences

- The Vite plugin owns the precache list (reachable import graph, worker
  scripts, manifest, icons).
- `vite` dev runs without the worker or download button; `pnpm smoke:packs`
  exercises registration, offline drawing, and `/sw-off.json` in Chromium.
- Code guards APIs missing before iOS 17 (`navigator.storage.estimate`, wake
  lock, compression streams). Safari clears non-home-screen site storage after
  7 days of inactivity.

## Revisit when

`workbox-build` works with the repository's dependency overrides at acceptable
install cost, or the worker needs Workbox routing strategies beyond precaching.
