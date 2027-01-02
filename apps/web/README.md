# `@av/web`

The redesigned web app (v2): a map, a time bar, and one pane for launches,
glides, routes, airspace and layers. It is at `/` since
[the swap](../../docs/swap.md), with [v1](../preview/README.md) at `/v1/`.
[Journeys](../../docs/journeys.md) has the taps from each question of a pilot to
its answer.

```sh
AV_API_BASE=http://127.0.0.1:8787 pnpm --filter @av/web dev   # / live data, /demo.html sample week
pnpm verify:web                                               # build, tests and browser checks
```

`/demo.html` plays the [sample week](../../packages/sample/README.md) and needs no
server. `?full` fills in the data that no server supplies yet. `?net=off`,
`?net=late`, `?net=loading` and `?net=failed` simulate a bad connection.

## How it works

Views read one shared object, `S` from `@av/state/view`. The
[command handlers](../../packages/state/README.md) change it and request a draw.
A shared command is written `name:argument`.
[commands.ts](../../packages/state/src/commands.ts) lists them, and the compiler rejects
any other.
Markup, keyboard shortcuts, links and tests use the same commands.
Copy data in views with object spread. TypeScript accepts readonly objects as
`Object.assign` targets, so views leave that API to the action owners.

Data come from the [feed](../../packages/feed/README.md) as readings: ready, loading
or blank. [`@av/pilot`](../../packages/pilot/README.md) turns them into calls.

The launches in view and their calls load first, and the land waits for them. Panes and
pages load on first use, or before it once the app is idle.

A folder imports only from the [layers below it](../../scripts/lint-layers.ts), which lint
checks. `dom` at
the bottom measures and touches the page.

## Style

Drawings are SVG text with class names, data attributes and custom properties.
Stylesheets give them the colours, lines and fonts of
[`@av/tokens`](../../packages/tokens/README.md), and canvases read the same tokens in
TypeScript. Keep CSS declarations in the stylesheet. Pass changing values
as CSS custom properties. Lint checks inline declarations. Check named objects with
`` satisfies Record<`--${string}`, string | number> ``. Text from users, links
or servers goes through `escapeText`.

[src/styles](src/styles/index.css) has a sheet for each folder of views. What several panes share,
such as their head, is in `shell.css`, and the wide layout in `wide.css`.

An icon has no word beside it, except on the first visits and with **Icon labels**
on. `Sign`, `IconButton` and `Fab` of [`@av/ui`](../../packages/ui/README.md) take
the word for a tap or a long press, the mouse and screen readers. A long label of a
button gets a short `word` too. Words that stay are
names, units, whole pages of text, and what people without the app read: the shared
picture and the pickup page.

## Tests

Calculations are tested beside their code. Everything that needs the app is tested by
what a pilot does, on the sample week:

- `open('open:elfer', 'glide')` puts the app back to noon and runs commands, and
  `go('glide-tune')` more of them. `has`, `find`, `tap` and `press` work on what is on the
  screen.
- Time does not pass by itself. `settle` draws until nothing is requested any more,
  `pass(ms)` lets time go by.
- `use(calmWeek({ speed: 60 }))` brings known weather, `changed({ … })` replaces
  single methods of the feed. Both end with the test.

A test is for something that would mislead or stop a pilot: a verdict, a missing
value that looks fine, a lost place, a link that opens something else.

## Write a view

Follow the [frontend conventions](../../AGENTS.md#frontend-conventions).
Keep local interactions in the component. For example,
[Privacy](src/pages/more/Privacy.tsx) owns its confirmation step.
Use a normal JSX handler for it.

Read shared values through [`@av/state/view`](../../packages/state/src/read.ts).
A pane reads the model and passes values down to the controls it owns.
A control sends an event back through a callback or a shared command.
Keep map input and the canvas lifetime in [stage.ts](src/map/stage.ts).
TypeScript checks nested writes even through aliases. Standard
[ESLint rules](../../eslint.config.mjs) keep writer imports out of JSX.

For shared behavior, [Glide](src/glide/Glide.tsx) gets its values from
`glideNow()` in `model.ts`. Its commands own shared transitions. Its dials
and their sliders live together in `settings.ts`.

- For a shared command use `act="glide-wind"` on a button of `@av/ui` or
  `data-act` on a plain element. A new setting also needs
  [a field and a reader](../../packages/state/README.md#add-a-setting).
- Import `./commands.ts` in the view, so both load together. In a folder with several
  bundles, such as `share`, each page has its own file of commands.
- A component with `useBeat` draws between two draws of the app. It reads what moves, such
  as `S.glide.along`, itself: a value handed down from its parent would stand still.
- Call the model while drawing, never at the top of a file or in an effect. The feed drops
  what a draw did not ask for.

## Add a pane or a page

1. In [state.ts](../../packages/state/src/state.ts) add its name to `Pane`, to
   `FULL_PAGES` for a page over the whole screen, or to `LAUNCH_PAGES`, `ROUTE_PAGES` or
   `GUIDE_PAGES` for a tab.
2. A pane exports a `PaneView`, a page a component. Register it in
   [register.ts](src/register.ts), or add a tab to `PAGES` of its pane. The compiler reports a name without one.
3. Add its commands to [commands.ts](../../packages/state/src/commands.ts) and `define`
   them. For commands reachable before opening the feature, register its shared loader
   in [register.ts](src/register.ts). The shell prepares the active views before render.
   Descriptor reads must be passive. Mount optional code with `usePart` so retries stop
   on unmount. Exercise a cold start as well as the preloaded fixture.
4. Optional for a pane: `provideBars` for its hours on the time bar, and `tool` for
   its drawings and gestures on the map.
   A new icon that only it draws goes in `paneIcons` ([`@av/tokens`](../../packages/tokens/README.md)).
5. Add its screens to `SCREENS`, which the tests and `pnpm smoke:screens` open, and the
   question that it answers to `JOURNEYS`. The tests fail for a pane or a page without a
   question.

## Add a map layer

1. Add it to `FieldId` and `RECIPES` in [`@av/feed`](../../packages/feed/README.md).
2. Add its colour scale to `scales` in `@av/tokens`, and its name and unit to
   `LAYERS`. `COLOURS` puts it into the picker.

The compiler then asks for its name in links, its picture in the picker, its text in
the guide and its values in the sample week.
