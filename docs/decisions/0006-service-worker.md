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
  finishes both the map and launch builds before emitting the worker.
  Workbox revisions cover both HTML shells, the web manifest and icons.
  The precache includes each reachable hashed script and stylesheet once.
- The page and hashed assets come from the precache (precache-first), so the
  active worker always serves its own `index.html` matched to its hashed
  assets and falls back to the network only on a precache miss. New deploys
  install a new worker in the background and activate cleanly via
  `worker-control.ts`.
- A controlled map watches its registration at startup, including in browser
  tabs sharing the installed app's worker. A waiting update can take over on
  a fresh navigation. Later updates wait for the page to hide, including when
  installation finishes in the background. The map reloads on takeover at
  startup or when shown again. Each return to the front checks for updates.
  A first install claims open pages without reloading them.
- Only a device that holds a pack, or the installed app, runs the worker.
  [worker-control.ts](../../apps/preview/src/features/packs/worker-control.ts)
  registers it on the first authorized download, on later
  visits after the first forecast is drawn, and removes it with the last
  pack outside the installed app. The installed app keeps it, so it starts
  offline without a pack; it pays an update check at each return to the
  front and the changed shell files of each deploy, on cellular too. A
  first visit in an ordinary browser tab skips registration and precaching.
- A waiting worker takes over only once every other window of the app is
  hidden: an old window in front keeps its shell's lazy files.
- The worker answers API requests only for runs held on the device
  ([held.ts](../../apps/preview/src/sw/held.ts)), and basemap, terrain, font
  and launch requests only for URLs a pack stored. Terrain over a stored tile
  reads as a 404 when the network fails, answers 5xx or sends no headers
  within 3 s, so the map draws the stored tile. On a slow link inside a pack
  the map then shows stored terrain for 30 s, and keeps it on tiles already
  shown until the view moves on. `/v1/catalog` and a model's `latest` come
  from the network, and from the device when it fails or takes longer than
  3 s. A failed request, or a stall on the 10 s wait or on terrain, marks its
  host down for 30 s. What a held run lacks goes to the network untimed, and
  reads as the API's 404 when the network fails. Downloads read past the
  worker.
- The device serves, of each model, the newest run every pack of the model
  holds, or the run most hold when they share none. A pack keeps that run
  beside its newest.
- `/sw-off.json` with `{"off": true}` is the kill switch. The worker reads it
  2 s after each load of the page it serves, stops answering, empties its
  database and caches and unregisters. The page reads it before every download
  and refresh: it deletes its packs, stores nothing, unregisters the worker
  and stops registering it. The browser may run the unregistration late,
  behind its own update check; nothing is stored or served meanwhile. A worker too broken to
  do that is replaced by deploying an `sw.js` that unregisters on activation.
- `/404.html` makes Cloudflare Pages answer 404 for a missing file in place of
  the page, site-wide, so a precache install during a deploy fails cleanly and
  retries. The map uses the precached `index.html`. Launch detail
  navigations try the network first, preserving named previews and 404s.
  On failure, the worker serves the matched `launches.html` shell. A
  downloaded launch resolves its slug from the pack before the catalog.
  The directory, unknown paths and missing assets retain their routes.
- Only `apps/preview/src/sw` and `apps/preview/src/features/packs` use
  `caches`, `indexedDB` or `navigator.serviceWorker`; `pnpm lint` enforces it.

## Consequences

- The precache list is ours: everything the page's import graph reaches, the
  worker scripts, the web manifest and icons. Another static file the shell
  needs offline joins the list in the plugin.
- Development (`vite`) runs without the worker and without the download
  button. `pnpm smoke:packs` checks both against a production build of the
  fixture: no worker without a pack, a download with its basemap (the
  basemap hosts answered by the script), its forecast with the network cut,
  and the kill switch with a saved launch.
- The first visit after a download is the first one the precached shell can
  serve offline: the worker installs while the pack downloads.
- Only Chromium is exercised; the code guards the APIs Safari lacks before iOS 17 (`navigator.storage.estimate`, wake lock, compression streams). Safari deletes the storage of a site that is
  not on the home screen after seven days without a visit; packs go with it
  and download again on the next visit with a network.

## Revisit when

`workbox-build` works with the repository's dependency overrides and the
install cost is acceptable, or the worker needs Workbox routing and strategies
beyond precaching.
