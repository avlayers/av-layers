# `@av/web`

The redesigned web app (v2): a map, a bar of time, and one pane between them.
It ships beside [v1](../preview/README.md) until [the swap](../../docs/swap.md).

```sh
AV_API_BASE=http://127.0.0.1:8787 pnpm --filter @av/web dev   # / live, /demo.html an invented week
pnpm test apps/web                                            # every screen, links, memory, parity with v1
TAPS=400 ROUNDS=12 pnpm test apps/web/test/taps.test.ts       # a long hunt with random taps
pnpm smoke:web                                                # the built site in a browser
```

`/demo.html` needs no server: [`@av/sample`](../../packages/sample/README.md)
answers instead. `?gaps` leaves blank what no server supplies today,
`?net=off`, `late` or `failed` plays a bad connection.

## How it works

- [core/state.ts](src/core/state.ts) holds everything the app knows in one
  plain object, `S`.
- [core/run.ts](src/core/run.ts) holds the commands: a name and one text
  argument, `open:<id>`. Markup says `data-act="layers"`; keys, links and tests
  use the same words. Every command ends in one draw of the page per frame.
- [core/world.ts](src/core/world.ts) asks the [feed](../../packages/feed/README.md)
  for the state on the screen. An answer is ready, loading or blank.
- A pane or page registers in [app.ts](src/app.ts) and loads on first use.
  `ownHours` gives it its own bar of hours, `tool` its own fingers on the map.
- `paint/` and each `*/chart.ts` return SVG as text; `Svg` puts it on the page.
  Text from outside goes through `escapeText`.

| Folder | |
|---|---|
| `shell` | the screen, panes, fingers, keys, the bar of time |
| `map` | layers, marks, wind and lines on the stage |
| `launch`, `board`, `glide`, `route`, `zone`, `layers`, `relief` | one pane each |
| `pages`, `guide`, `share`, `offline`, `live` | pages over the map |
| `paint` | the pictures of launches, days and weeks |

Styles are cascade layers over [`@av/tokens`](../../packages/tokens/README.md):
`tokens, base, ui, app`. A stylesheet reads colours from tokens only.
