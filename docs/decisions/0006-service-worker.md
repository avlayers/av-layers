# 0006. A service worker serves the app shell and held forecast builds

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
- [worker-registration.ts](../../apps/preview/src/features/packs/worker-registration.ts)
  registers the worker after the first forecast is drawn.
- `/sw-off.json` with `{"off": true}` is the kill switch. The worker reads it
  on every page load and unregisters itself and deletes its caches; the page
  stops registering it. A worker too broken to do that is replaced by
  deploying an `sw.js` that unregisters on activation.
- `/404.html` makes Cloudflare Pages answer 404 for a missing file, so a
  precache install during a deploy fails cleanly and retries.
- Only `apps/preview/src/sw` and `apps/preview/src/features/packs` use
  `caches`, `indexedDB` or `navigator.serviceWorker`; `pnpm lint` enforces it.

## Consequences

- The precache list is ours: everything the page's import graph reaches, the
  worker scripts, the web manifest and icons. Another static file the shell
  needs offline joins the list in the plugin.
- Development (`vite`) runs without the worker. `pnpm smoke:packs` checks it
  against a production build of the fixture.
- A long-lived tab keeps its worker until it closes.

## Revisit when

`workbox-build` works with the repository's dependency overrides and the
install cost is acceptable, or the worker needs Workbox routing and strategies
beyond precaching.
