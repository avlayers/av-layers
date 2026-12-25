# 0012: Ship v2 beside v1 until the swap

**Status:** proposed, 2026-12-24

## Context

The redesign replaces every view of the web app. The app of today
([apps/preview](../../apps/preview/README.md), v1) is what CI, the deploy, the
service worker, saved links and pilots' phones depend on, and work on it goes
on. Rebuilding it view by view inside its own tree would hold both designs in
one bundle and one set of styles for months.

## Decision

- v2 is a second app, [apps/web](../../apps/web/README.md), over new packages
  with one direction of imports: `tokens` → `sky` → `pilot` → `feed` →
  `map`, `ui` → `web`. `apps/preview/src` stays as it is.
- One Pages deployment carries both. One word in
  [fronts.ts](../../scripts/fronts.ts) names the app at `/`; the other answers
  at `/v1/` or `/v2/`. [The swap](../swap.md) owns the steps.
- Both read the same API, launch files, airspace release and icons, speak the
  same links and remember places, routes, view and units under the same keys.
  [Parity tests](../../apps/web/test/parity/links.test.ts) hold them to it.
- The [feed](../../packages/feed/README.md) answers every question with
  `ready`, `loading` or `blank`. What no server supplies yet has a name in
  [`GAPS`](../../packages/feed/src/gaps.ts) and stays on the screen as a blank
  spot.
- Prettier lays out v2 and its packages, and the linter keeps them readable:
  one declaration a line, no nested ternaries, functions under 80 lines,
  folders that import in one direction
  ([eslint.config.mjs](../../eslint.config.mjs)).
- Libraries: MapLibre draws the land, Preact the page. Four pieces are our
  own. `Stage` paints colours, wind and marks on canvases over the land, so a
  theme never touches them. `ReliefView` draws sheets of air, cloud and sun
  over the 3D ground, which MapLibre's terrain has no layer for. `asks`
  replaces a query library: map answers arrive in parts, have to be released,
  and hours a finger passes are never requested. `core/run` holds one plain
  state and named commands, so markup, keys, links and tests say the same
  words.

## Consequences

- Two apps to lint, type check, test and build until v1 goes.
- A build of v2 that fails in the deploy step is left out of that deploy; v1
  ships.
- A changed link word, storage key or wire field has to pass the parity tests.
- Offline areas can be downloaded in v1 only. Its worker serves what they hold
  to both apps.

## Revisit when

`FRONT` has been `v2` for a month. [Then v1 goes](../swap.md#after-the-swap).
