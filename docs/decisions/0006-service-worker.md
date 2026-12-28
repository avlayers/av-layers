# 0006. A service worker serves the app shell and held forecast builds

**Status:** accepted, 2026-12-04; registration for every visitor, 2026-12-16 ([#974](https://github.com/avlayers/av-layers/issues/974))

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
- The app checks registration after the first forecast
  ([worker-registration.ts](../../apps/preview/src/features/packs/worker-registration.ts)),
  and a pack download registers it at once. A browser tab without a pack skips
  a first install unless the browser reports a Wi-Fi link without Save-Data or
  2G (the packs' network rule; Safari, Firefox, and browsers that report no
  link type skip first install until a pack downloads or the app is installed).
  The worker stays when the last pack is removed.
- Pack holders and the installed app activate a waiting update within 3 s of
  opening or once all app windows hide, then reload
  ([worker-control.ts](../../apps/preview/src/features/packs/worker-control.ts)).
  A browser tab without a pack asks only when the pilot reloads it (one more
  reload); otherwise its update waits until a navigation finds no window on the
  old worker. First installs claim open pages without reloading.
- [Startup](../../apps/preview/src/features/packs/worker-observation.ts)
  holds forecast requests while a waiting worker takes over. Active requests
  can keep the old worker alive. Another visible window releases the hold
  immediately. The opening deadline releases it if no reply arrives. A late
  takeover leaves the visible map in place until the next show.
- With a worker installed and no pack, offline opens show an empty map.
  Only pack storage supplies offline `catalog` and `latest` responses.

### Routing, timeouts, and held runs

- **Held builds & assets**: the worker serves API requests for held runs
  ([held.ts](../../apps/preview/src/sw/held.ts)) and basemap, terrain, font, and
  launch requests for URLs stored by a pack. Downloads bypass the worker.
- **Offline fallback**: [the worker](../../apps/preview/src/sw/held.ts) tries
  discovery online for 3 s with held runs, or 10 s for a download in progress.
  After a short discovery timeout the next request tries online again. A long
  discovery timeout, a stall fetching finer terrain above a stored tile, or a
  network error triggers a 30 s cooldown for that host. A 429 uses `Retry-After`
  or defaults to 30 s. A 5xx falls back for that request. Missing run data
  goes to the network.
- **Run selection.** [The pack store](../../apps/preview/src/features/packs/pack-store.ts)
  excludes expired and blocked runs. It prefers a complete run, then the one
  held by the most packs, then the latest cycle and correction.
- **404 & launch pages**: `/404.html` makes Cloudflare Pages return 404 for
  missing files so precache installs fail cleanly during deploys. Launch
  directory and detail navigations try network first and fall back to precached
  `launches.html` (resolving downloaded slugs from the pack before the catalog).

### Kill switch and boundaries

- The worker reads `/sw-off.json` during the 2 s navigation grace period.
  This keeps takeover clear of the first asset requests and lets the page
  commit before shutdown. On `{"off": true}` it deletes packs, clears caches
  and IndexedDB, then unregisters. The page checks before downloads and refreshes.
  A broken worker can be replaced by deploying an unregistering `sw.js`.
- Only `apps/preview/src/sw`, `apps/preview/src/features/packs` and v2's
  `apps/web/src/shell/{wipe,worker}.ts` may access `caches`, `indexedDB`, or `navigator.serviceWorker` (enforced by `pnpm lint`).

## Consequences

- The Vite plugin owns the precache list (reachable import graph, worker
  scripts, manifest, icons).
- `vite` dev runs without the worker or download button; `pnpm smoke:packs`
  exercises registration, offline drawing, and `/sw-off.json` in Chromium.
- Code guards APIs missing before iOS 17 (`navigator.storage.estimate`, wake
  lock, compression streams). The Home Screen app has its own storage.
  [Download there](../../README.md#before-losing-signal) on iOS.

## Revisit when

`workbox-build` works with the repository's dependency overrides at acceptable
install cost, or the worker needs Workbox routing strategies beyond precaching.
