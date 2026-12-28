# `@av/web`

The redesigned web app (v2): a map, a time bar, and one pane for launches,
glides, routes, airspace and layers. It is deployed with
[v1](../preview/README.md) until [the swap](../../docs/swap.md).
[Journeys](../../docs/journeys.md) has the taps from each question of a pilot to
its answer.

```sh
AV_API_BASE=http://127.0.0.1:8787 pnpm --filter @av/web dev   # / live data, /demo.html sample week
pnpm test:web                                                 # the app and its packages
pnpm verify:web                                               # build, tests and browser checks
AV_API_BASE=https://windy-av-api-production.jdorrance.workers.dev pnpm build:site   # needed by the next two
pnpm live:web                                                 # the deployed forecast in v2, in several regions
pnpm speed:web                                                # first forecast and drawing times beside v1
```

`/demo.html` uses the [sample week](../../packages/sample/README.md) and needs no
server. It has the same [gaps](../../packages/feed/src/gaps.ts) as the server;
`?full` fills them. `?net=off`, `?net=late`, `?net=loading` and `?net=failed`
simulate a bad connection.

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

An icon has no word beside it. `Sign`, `IconButton` and `Fab` of
[`@av/ui`](../../packages/ui/README.md) take the word for a tap or a long press,
the mouse and screen readers; the setting "Icon labels" shows it beside the icon.
Words that stay are names, units, whole pages of text, and what people without
the app read: the shared picture and the pickup page.

## Tests

Calculations are tested beside their code. Everything that needs the app is in
[test/](test/app.ts), by what a pilot does: `map`, `time`, `launch`, `glide`,
`route`, `share` and so on.

- [test/app.ts](test/app.ts) starts the app once for all files of a worker, on
  the sample week without what no server supplies yet. `open('open:elfer',
  'glide')` puts it back to noon and runs commands; `find`, `tap` and `press`
  work on what is on the screen.
- Time does not pass by itself: `settle` draws until nothing is requested any
  more, `pass(ms)` lets time go by. A test waits for nothing.
- [test/weather.ts](test/weather.ts) has weeks with known weather, for example
  `use(calmWeek({ speed: 60 }))`. `changed({ … })` replaces single methods of the
  feed. The feed and the size of the page are put back after every test.
- [test/screens.ts](test/screens.ts) lists every screen. Each one is checked for
  buttons without a name, commands that do not exist and broken numbers.
- [test/parity](test/parity/links.test.ts) compares v2 with v1.

A test is for something that would mislead or stop a pilot: a verdict, a missing
value that looks fine, a lost place, a link that opens something else. The whole
suite takes less than a minute.

## Add a pane or a page

1. Add its name in [core/state.ts](src/core/state.ts): to `Pane`, to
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
4. Add its screens to [test/screens.ts](test/screens.ts), and the question that it
   answers to [test/journeys.ts](test/journeys.ts). The tests fail for a pane or a
   page without one.

## Add a map layer

1. Add it to `FieldId` in [`@av/feed`](../../packages/feed/src/feed.ts) and to
   `RECIPES` in [live/maps/fields.ts](../../packages/feed/src/live/maps/fields.ts).
2. Add its colour scale to
   [scales.ts](../../packages/tokens/src/scales.ts) and its name and unit to
   `LAYERS` in [map/layers.ts](src/map/layers.ts). `COLOURS` puts it into the picker.
3. The compiler then asks for its name in links
   ([core/link/names.ts](src/core/link/names.ts)), its picture in the picker, its
   text in the guide and its values in the
   [sample week](../../packages/sample/src/feed/values.ts).
