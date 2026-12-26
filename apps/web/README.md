# `@av/web`

The redesigned web app (v2): a map, a time bar, and one pane for launches,
glides, routes, airspace and layers. It is deployed with
[v1](../preview/README.md) until [the swap](../../docs/swap.md).

```sh
AV_API_BASE=http://127.0.0.1:8787 pnpm --filter @av/web dev   # / live data, /demo.html sample week
pnpm test apps/web
TAPS=400 ROUNDS=12 pnpm test apps/web/test/taps.test.ts       # a longer run of random taps
pnpm verify:web                                               # build, tests and browser checks
pnpm speed:web                                                # first forecast and drawing times beside v1
```

`/demo.html` uses the [sample week](../../packages/sample/README.md) and needs no
server. `?gaps` leaves out the data that no server supplies yet. `?net=off`,
`?net=late` and `?net=failed` simulate a bad connection.

## Structure

- [core/state.ts](src/core/state.ts): the state of the app, `S`, a plain object.
- [core/run.ts](src/core/run.ts): commands, as `name:argument`. Markup
  (`data-act="layers"`), keyboard shortcuts, links and tests use the same ones.
- [core/frames.ts](src/core/frames.ts): the render loop. In every frame it
  advances the animations and then draws the page from `S`.
- [core/feed.ts](src/core/feed.ts): the open [feed](../../packages/feed/README.md).
  A reading is ready, loading or blank.
- [core/assessment.ts](src/core/assessment.ts): the call for a launch and an hour,
  from [`@av/pilot`](../../packages/pilot/README.md).
- [register.ts](src/register.ts): the panes and full pages. Their code loads on
  first use.
- [shell/firstlook.ts](src/shell/firstlook.ts): the launches in view and their
  calls load first. The land, the other parts and the service worker follow.
- [shell/worker.ts](src/shell/worker.ts): the service worker, and how an open app
  changes to a new version.

Folders of `src`, lowest layer first. A folder imports only from those above it
([lint-layers.ts](../../scripts/lint-layers.ts)).

| Folder | Content |
|---|---|
| `core` | State, commands, time, feed, links, storage |
| `paint` | Pictures of launches, days and weeks |
| `parts` | Pane, headers, rows and buttons used by several screens |
| `map` | Layers, wind and marks on the map |
| `places` | Opening, saving and naming places |
| `timebar`, `layers` | Time bar, layer picker |
| `launch`, `glide`, `route`, `zone`, `board` | One pane each |
| `relief` | 3D view |
| `share` | Links and shared pictures |
| `pages`, `guide`, `offline` | Full pages |
| `shell` | Page layout for phones and wide screens, gestures, keyboard |

## Style

Drawings are SVG text with class names, data attributes and custom properties.
Stylesheets in [styles/](src/styles/index.css) and `@av/sky/sky.css` set colours, lines and
fonts from [`@av/tokens`](../../packages/tokens/README.md). Canvases read the same
tokens in TypeScript. Text from users, links or servers goes through `escapeText`.

## Add a pane or a page

1. Add its name in [core/state.ts](src/core/state.ts): to `Pane` and `PANES`, to
   `FULL_PAGES` for a page over the whole screen, or to `LAUNCH_PAGES`,
   `ROUTE_PAGES` or `GUIDE_PAGES` for a tab.
2. A pane exports a `PaneView` ([parts/panes.ts](src/parts/panes.ts)), a page a
   component. Add it to [register.ts](src/register.ts), or a tab to `PAGES` of its
   pane. The compiler reports a name without one.
   Commands that may run before the pane has loaded go into `defineLazy` there,
   at least the one that opens it. Any other command loads every part first.
3. Optional for a pane: `provideBars` ([core/bars.ts](src/core/bars.ts)) for its hours on the
   time bar, and `tool` ([map/tools.ts](src/map/tools.ts)) for its drawings and
   gestures on the map.
4. Add its screens to [test/screens.ts](test/screens.ts).

## Add a map layer

1. Add it to `FieldId` in [`@av/feed`](../../packages/feed/src/feed.ts) and to
   `RECIPES` in [live/maps/fields.ts](../../packages/feed/src/live/maps/fields.ts).
2. Add its colour scale to
   [scales.ts](../../packages/tokens/src/scales.ts) and its name and unit to
   `LAYERS` in [map/layers.ts](src/map/layers.ts). `MAIN` puts it into the picker.
3. The compiler then asks for its name in links
   ([core/link/names.ts](src/core/link/names.ts)), its picture in the picker, its
   text in the guide and its values in the
   [sample week](../../packages/sample/src/feed/values.ts).
