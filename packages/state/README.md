# `@av/state`

What the [web app](../../apps/web/README.md) is doing, without how it looks: the open
place, pane, time and settings, the commands that change them, and the forecast and
verdict of what is open.

```ts
import { act, assessNow, connect, define, drawScreen, runBeforeDraw, S, setDraw, syncClock, update } from '@av/state';

setDraw(() => drawScreen(finish => {
  syncClock();
  runBeforeDraw();
  if (S.site) paint(S.site.name, assessNow(S.site).call.verdict);
  finish();
}));
connect(feed); // of @av/feed
define({ words: () => update(S, { words: !S.words }) });
act('words'); // the command of data-act="words"; draws in the next frame
```

- [`@av/state/view`](src/read.ts) exposes read-only `S`, `frame` and selectors
  to JSX. Export a new view selector there. The main entry re-exports it.
  Both see the same live state. No copy or synchronization is needed.
- Both entries expose a read-only `S`. Commands and controllers use `update(S, { t })`
  or `update(S.map, { height })`. This applies a typed patch immediately and schedules
  one draw for the frame, including after an await. A continuous gesture can pass
  `beat` as its third argument. Preparation inside `runBeforeDraw` already has a draw.
  Use `render()` for external changes such as new feed data and code loading.
  Tests can arrange initial state through `@av/state/testing` without scheduling draws.
- [commands.ts](src/commands.ts) lists every command with its argument. Add a new one there,
  then `define` it.
- Read forecasts inside `drawScreen`. The page hands its finish callback to the map.
  Updates sharing a frame keep all visible requests until the map draws or skips it.
  A resize or animation alone cannot release the page's requests.
  `syncClock()` sets the time zone and the daylight of the open place, and
  `runBeforeDraw()` clears what was kept for the last draw.
- `@av/state/link` reads and writes the address, `@av/state/store` the local storage. Both
  use the formats of v1. `@av/state/link/write` is the writer alone, for a dynamic import:
  the entry reads the link at the start and writes one only after a change.
- The app measures the page: `frame` and `setKeyboard` get the size, `setView` the part of
  the map on the screen.

[main.ts](../../apps/web/src/main.ts) has the order of a start: `restore` the settings,
`connect` a feed, set the time, then follow the link.

## Short names

- `S`: the state. Everything the app shows follows from it and the data of the feed.
- `act`: runs a command, as the `data-act` of a button does.
- `beat`: asks for a frame that moves only what follows a gesture or an animation, without
  drawing the app. `onBeat` adds such a follower.
- `words`: as a setting and a command, the icon labels. In a `Message`, its text for screen
  readers. In `@av/sky/svg`, the function that draws text.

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
