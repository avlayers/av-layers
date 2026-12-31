# `@av/state`

What the [web app](../../apps/web/README.md) is doing, without how it looks: the open
place, pane, time and settings, the commands that change them, and the forecast and
verdict of what is open.

```ts
import { act, assessNow, beginDraw, connect, define, endDraw, runBeforeDraw, S, setDraw, syncClock } from '@av/state';

setDraw(() => {
  beginDraw();
  syncClock();
  runBeforeDraw();
  if (S.site) paint(S.site.name, assessNow(S.site).call.verdict);
  endDraw();
});
connect(feed); // of @av/feed
define({ words: () => void (S.words = !S.words) });
act('words'); // the command of data-act="words"; draws in the next frame
```

- `S` is one plain object. Change it in a command, or call `render()` afterwards.
- [commands.ts](src/commands.ts) lists every command with its argument. Add a new one there,
  then `define` it.
- Read forecasts between `beginDraw()` and `endDraw()`: the feed drops what a draw did
  not ask for. `syncClock()` sets the time zone and the daylight of the open place, and
  `runBeforeDraw()` clears what was kept for the last draw.
- `@av/state/link` reads and writes the address, `@av/state/store` the local storage. Both
  use the formats of v1.
- [`@av/state/glide`](src/glide/index.ts) and [`@av/state/route`](src/route/index.ts)
  load with the features that need them. Read `glideNow()` and `routeNow()` during a draw.
  They share the forecast, path and hourly verdicts across the pane, 3D view and shared link.
  Use the same imports in commands to move a glide endpoint or edit and undo a route.
- The app measures the page: `frame` and `setKeyboard` get the size, `setView` the part of
  the map on the screen.

[main.ts](../../apps/web/src/main.ts) has the order of a start: `restore` the settings,
`connect` a feed, set the time, then follow the link.

## Add a setting

1. Add the field and its first value in [state.ts](src/state.ts): to `MapState` if it is
   about the map, else to `State`.
2. Add its reader in [store/settings.ts](src/store/settings.ts), for a switch of
   the map its name in `flags`, for any other one `flag` in `pilotReader` or `lookReader`.
   Without a reader it is forgotten on reload.
3. List its command in [commands.ts](src/commands.ts), and `define` it beside the view
   that has the switch.

## Names for the design

`Theme` and the `icon` of a `Message` or a `Bar` are names only. A table typed by them, as
in [look.ts](../../apps/web/src/paint/look.ts), makes the compiler ask for what is missing.
