# 0006. A service worker serves the app shell and held forecast builds

**Status:** accepted, 2026-12-04; registration for every visitor, 2026-12-16 ([#974](https://github.com/avlayers/av-layers/issues/974)),
Cache API for the shell, 2026-12-31

## Context

Pilots open the map at launches with little or no signal. The app must start
and draw forecasts it already downloaded while every feature keeps requesting
the same URLs through the same client.

[vite-plugin-pwa](https://vite-pwa-org.netlify.app/) adds ~265 packages via
`workbox-build`, and its file globbing returns nothing under this repository's
patched `minimatch` override.

## Decision

### Shell precaching and registration

- One service worker at `/` uses the browser Cache API. With the same 107
  precache URLs, its script weighed 9,214 bytes gzip against 12,304 with
  Workbox 7. Vite supplies every key the app needs for routing.
- The `serviceWorker` plugin of the Vite build builds both map and launch pages
  before emitting the worker, precaching both HTML shells, manifest, icons, and
  each reachable hashed asset once.
- The worker keeps the existing `av-shell-v1` cache, Workbox revision keys
  for pages and plain paths for hashed files. That lets an update or rollback
  reuse unchanged entries. Install fills missing keys one at a time and fails
  on a broken download or a redirect to another resource. Only activation
  removes obsolete keys, so the old worker can serve its files while waiting.
- The 3D view's chunk (`3d-*`) stays out of the precache. Its first opening
  stores it. A pack holder's device also stores it before a hidden update
  takes over, on a page load and on a pack change, so it opens 3D offline.
  Install never waits on it.
- Shell and hashed assets serve precache-first (falling back to network on a
  miss) so each worker serves `index.html` matched to its hashed chunks.
- While v1 is in front, v2's page and chunks stay out of the precache. The
  worker caches them on the first visit to `/v2/`. Before v2 marks an area
  ready, its controller checks the installed shell against the file list.
  A save or retry also repairs missing files. For a shared file with an
  unchanging URL, the bytes must match the installed revision.
- The app checks registration after the first forecast, and a pack download
  registers it at once. A browser tab without a pack skips a first install
  unless the browser reports a Wi-Fi link without Save-Data or 2G (the packs'
  network rule; Safari, Firefox, and browsers that report no link type skip
  first install until a pack downloads or the app is installed). The worker
  stays when the last pack is removed.
- Pack holders and the installed app activate a waiting update within 3 s of
  opening or once all app windows hide, then reload. A browser tab without a
  pack asks only when the pilot reloads it (one more reload); otherwise its
  update waits until a navigation finds no window on the old worker. First
  installs claim open pages without reloading.
- A page whose lazy file the site has deleted (`RETAINED_ASSET_RELEASES` in
  `scripts/operations.ts`; the 3D chunk changes on most releases) installs the
  new version, asks it to take over and reloads once it is in charge. The old
  worker would answer a plain reload with its own page. If the update fails,
  is refused or an area downloads within 30 s, the page stays.
- Startup holds forecast requests while a waiting worker takes over. Active
  requests can keep the old worker alive. Another visible window releases the
  hold immediately. The opening deadline releases it if no reply arrives. A late
  takeover leaves the visible map in place until the next show.
- With a worker installed and no pack, offline opens show an empty map.
  Only pack storage supplies offline `catalog` and `latest` responses.

### Routing, timeouts, and held runs

- **Held builds & assets**: the worker serves API requests for held runs and
  basemap, terrain, font, and launch requests for URLs stored by a pack.
  Downloads bypass the worker.
- **Offline fallback**: the worker tries discovery online for 3 s with held
  runs, or 10 s for a download in progress. After a short discovery timeout the
  next request tries online again. A long discovery timeout, a stall fetching
  finer terrain above a stored tile, an unheld data stall for a
  device-discovered run, or a network error triggers a 30 s cooldown for that
  host. A 429 uses `Retry-After` or defaults to 30 s. A 5xx falls back for that
  request. Missing run data goes to the network; when the run's discovery came
  from the device or its host is on cooldown, the worker waits 1.5 s for
  response headers and then answers `404` (`x-av-miss`).
- **Run selection.** The pack store excludes expired and blocked runs. It
  prefers a complete run, then the one held by the most packs, then the latest
  cycle and correction.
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
- [`@av/packs`](../../packages/packs/README.md) holds the storage, the downloads and the
  answers for held runs. The app owns the shell, the registration and the controls.
- v2 saves areas with the same packs, in an engine chunk of `@av/feed` that is in v2's
  precache, also on devices with v1 in front that opened v2. Each deploy that changes
  the engine downloads it again (about 27 KB gzip). v2 registers the worker for a
  download even on a metered link, holds reloads while one runs, and its data deletion
  stops the downloads before it deletes.
- Only the worker, the packs, and v2's registration and data deletion may access
  `caches`, `indexedDB` or `navigator.serviceWorker` (enforced by `pnpm lint`).

## Consequences

- The Vite plugin owns the precache list (reachable import graph, worker
  scripts, manifest, icons).
- `vite` dev runs without the worker or download button; `pnpm smoke:packs`
  exercises registration, offline drawing, and `/sw-off.json` in Chromium.
- Code guards APIs missing before iOS 17 (`navigator.storage.estimate`, wake
  lock, compression streams). The Home Screen app has its own storage.
  [Download there](../../README.md#before-losing-signal) on iOS.

## Revisit when

The shell needs routing beyond Vite’s manifest or the browser cache keys
need to change. Test upgrades and rollbacks with the previous worker.
