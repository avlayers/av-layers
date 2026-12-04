# 0006. A service worker serves the app shell and held forecast builds on devices that hold a pack

**Status:** accepted, 2026-12-04

## Context

Pilots open the map at launches with little or no signal. The app must start
and draw forecasts it already downloaded there, while every feature keeps
requesting the same URLs through the same client.

[vite-plugin-pwa](https://vite-pwa-org.netlify.app/) is the maintained way to
add a Workbox service worker to a Vite app. Its `workbox-build` dependency
adds about 265 packages, and its file globbing returns nothing under this
repository's patched `minimatch` override.

## Decision

- [sw.ts](../../apps/preview/src/sw/sw.ts) is the only service worker.
  `workbox-precaching` installs, versions and serves the shell.
- The `serviceWorker` plugin in [vite.config.ts](../../apps/preview/vite.config.ts)
  builds it after the app and passes the precache list: the page, web manifest
  and icons by content hash, and every hashed script and stylesheet.
- The page comes from the network, so a deploy shows on the next load, and
  from the precache on a network failure, a 5xx or after 2.5 s. Hashed assets
  come from the precache.
- A new worker waits until every tab of the old one has closed. On first
  install it claims the page that registered it.
- Only a device that holds a pack runs the worker.
  [worker-registration.ts](../../apps/preview/src/features/packs/worker-registration.ts)
  registers it on the first download (or the first saved launch or route), on
  later visits after the first forecast is drawn, and removes it with the last
  pack. A visit without packs has no worker, no precache download and no
  intercepted request.
- The worker answers API requests only for runs held on the device
  ([held.ts](../../apps/preview/src/sw/held.ts)), and basemap, terrain, font
  and launch requests only for URLs a pack stored. `/v1/catalog` and a model's
  `latest` come from the network, and from the device when it fails or takes
  longer than 1.5 s. A slow answer is not remembered as a dead network.
- `/sw-off.json` with `{"off": true}` is the kill switch. The worker reads it
  on every page load, stops answering, empties its database and caches and
  unregisters; the page forgets its packs, unregisters the worker too and stops
  registering it. The browser may run the unregistration late, behind its own
  update check; nothing is stored or served meanwhile. A worker too broken to
  do that is replaced by deploying an `sw.js` that unregisters on activation.
- `/404.html` makes Cloudflare Pages answer 404 for a missing file, so a
  precache install during a deploy fails cleanly and retries.
- Only `apps/preview/src/sw` and `apps/preview/src/features/packs` use
  `caches`, `indexedDB` or `navigator.serviceWorker`; `pnpm lint` enforces it.

## Consequences

- The precache list is ours: everything the page's import graph reaches, the
  worker scripts, the web manifest and icons. Another static file the shell
  needs offline joins the list in the plugin.
- Development (`vite`) runs without the worker and without the download
  button. `pnpm smoke:packs` checks both against a production build of the
  fixture: no worker without a pack, a download, its forecast with the network
  cut, and the kill switch.
- The first visit after a download is the first one the precached shell can
  serve offline: the worker installs while the pack downloads.
- A long-lived tab keeps its worker until it closes.

## Revisit when

`workbox-build` works with the repository's dependency overrides and the
install cost is acceptable, or the worker needs Workbox routing and strategies
beyond precaching.
