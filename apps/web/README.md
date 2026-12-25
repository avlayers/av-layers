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
  use the same words.
- [core/frames.ts](src/core/frames.ts) is the one loop: once a frame every
  motion takes its step, then the page is drawn from `S`.
- [core/world.ts](src/core/world.ts) asks the [feed](../../packages/feed/README.md)
  for the state on the screen. An answer is ready, loading or blank.
- A pane or page registers in [app.ts](src/app.ts) and loads on first use.
  `ownHours` gives it its own bar of hours, `tool` its own fingers on the map.
- [shell/firstlook.ts](src/shell/firstlook.ts): the launches in view and their
  calls load first; the land, the other parts and the worker wait for them.
- Pictures are functions that return SVG as text; `Svg` puts it on the page.
  Text from outside goes through `escapeText`.

A folder imports from the ones above it, never the other way; the linter holds
the list (`WEB_FOLDERS` in [eslint.config.mjs](../../eslint.config.mjs)).

| Folder | |
|---|---|
| `core` | state, commands, time, the feed, links, what the phone remembers |
| `paint` | the pictures of launches, days and weeks |
| `parts` | the pane, heads, rows and buttons that several screens share |
| `live`, `map`, `places` | measured wind; layers and marks on the stage; opening and naming places |
| `timebar`, `layers` | the bar of time; the picker of layers |
| `launch`, `glide`, `route`, `zone`, `board` | one pane each, unknown to each other |
| `relief`, `share` | the view from the side; pictures and links that leave the phone |
| `pages`, `guide`, `offline` | pages over the map |
| `shell` | the screen around all of it: phone, big screen, fingers, keys |

Styles are cascade layers over [`@av/tokens`](../../packages/tokens/README.md):
`tokens, base, ui, app`. A stylesheet reads colours from tokens only.
