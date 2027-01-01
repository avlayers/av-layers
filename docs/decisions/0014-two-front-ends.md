# 0014: Build the redesign as a second web app

**Status:** accepted, 2026-12-28

## Context

The redesign changes every view of the web app. The current app, v1
([apps/preview](../../apps/preview/README.md)), is under development, and CI, the
deploy, the service worker, saved links and installed copies depend on it. A
rewrite inside `apps/preview` would keep two designs in one bundle and one set
of stylesheets for months.

## Decision

- v2 is a separate app, [apps/web](../../apps/web/README.md), on new packages.
  v1 adds the switch in Settings and honours data deletion from a v2 tab.
  Imports go in one direction: `air` → `pilot` → `feed` → `state` → `tokens` →
  `sky` → `map`, `ui` → `charts` → `web`. `air`, `pilot`, `feed` and `state` hold
  no design, so another front end can use them.
- Both apps draw the Windgram and the Sounding with
  [@av/charts](../../packages/charts/README.md); `@av/windgram` places them in v1.
- One Pages deployment contains both apps. `FRONT` selects the one at `/`; the
  other is at `/v1/` or `/v2/`. [The swap](../swap.md) has the steps.
- Both apps use the same API, launch files, airspace release, link format and
  storage keys. Tests compare them.
- Every method of the [feed](../../packages/feed/README.md) returns `ready`,
  `loading` or `blank`. Data that no server supplies are listed as
  `GapId`, and the screen shows their place as empty.
- [@av/tokens](../../packages/tokens/README.md) has all colours, sizes and
  fonts. Stylesheets set the look; TypeScript sets geometry, class names and
  data. Lint rules enforce both, the order of imports, views that only
  draw, functions below 80 lines and one declaration per line. Prettier formats v2 and its packages.
- MapLibre draws the land and Preact the page. Four parts are custom:
  - `Stage` draws layers, wind and marks on canvases above the land, so a change
    of the map theme does not redraw them.
  - [@av/route3d](../../packages/route3d/README.md) draws the 3D view, because
    the terrain of MapLibre has no volumes for cloud, lift and airspace.
  - `RequestCache` loads data, because map answers arrive in parts, need an
    explicit release, and are not requested for hours that a drag passes.
  - `define` and `act` give commands a name, shared by markup, keyboard
    shortcuts, links and tests.

## Consequences

- CI checks, tests and builds two apps until v1 is deleted.
- If the build of v2 fails during a deploy, v1 deploys without it.
- A change of a link parameter, storage key or API field has to pass the
  comparison with v1.
- Both apps save offline areas with `@av/packs`; one service worker serves them.

## Revisit when

`FRONT` has been `'v2'` for a month and v1 can be
[deleted](../swap.md#after-the-swap).
