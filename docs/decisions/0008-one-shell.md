# 0008. One shell: Clock, Field dock, wind column, sheets

**Status:** accepted, 2026-12-16 ([#991](https://github.com/avlayers/av-layers/pull/991))

## Context

The map's controls had grown view by view: a compact timeline with hour cells
and day previews, a Field row, a `⋯` menu, a wind slider and a right rail. Each
worked; together they did not read as one product. On a 390 × 844 phone the map
showed 19 tap targets before any content, 27 with a card open. The owner asked
for a ground-up redesign, picked a direction after four render rounds, reviewed
the running build, and asked for a full swap with no flag.

## Decision

- [`apps/preview/src/shell/`](../../apps/preview/src/shell/app.tsx) is the only shell.
  Time has one place (the Clock, a continuous tape under a fixed needle), the
  Field one (the Field dock), wind one (the wind column, with AGL | MSL), and
  everything secondary opens as a sheet (Layers, Key, Settings, Help), loaded
  after the first forecast draws. Vite's loader never asks again for a
  stylesheet whose request failed, so `useSheets` in `shell/app.tsx` does.
- The old shell was deleted in the same change: the compact timeline, the
  Field row, the `⋯` menu, the wind slider and their tests.
- Controllers keep finding their hosts by id (`#map`, `#clock`,
  `#point-summary`, `#point-card`, `#route-host`, `#packs-host`, …), so the
  forecast, map and point code under the views changed only where the new
  layout reshapes it: the point card's head, the route strip, the Field key,
  the hover readout, the wave transect's height, the camera that frames a
  tapped place above the bottom stack, and the overlays' day-preview drawing,
  which went with the old timeline.
- Shell styles sit in their own cascade layer, `shell`, after `features`
  ([DESIGN.md](../../apps/preview/DESIGN.md#layers-and-files)). `shell.css`
  says where each view sits and styles the shell's own controls (`sh-`, the
  Clock's `ck-`); a view's look stays in the sheet beside it.
- The sheets have their own bundle budget row
  ([vite.config.ts](../../apps/preview/vite.config.ts)).

## Where each control went

| Before | Now |
|---|---|
| Compact timeline: hour cells, day chips | Clock: tape, read row with Now, week bar; on a wide screen the read row stands at the tape's left |
| 3★+ bracket | the needle hour's stars as a figure in the read row |
| Afternoon link | the outlook's hours on the tape past the map's last; a tap opens that day's Windgram |
| Held-press day preview, hover ghost | dropped |
| Field row and its legend | Field dock; the chosen Field opens its Key sheet |
| Clouds and Rain switches | Field dock |
| `⋯` menu: expert Fields, isobars, convergence lines, wind style, airspace | Layers sheet |
| Layer key popover in the dock: ramp, opacity, Ascent only, overlay keys | Key sheet |
| `⋯` menu: Terrain and wave | Key sheet |
| `⋯` menu: units, theme, offline areas, About | Settings sheet |
| Shortcut list | Help sheet |
| Wind slider and switch | Wind column: TOL, ladder and SFC as one slide, switch; where a screen folds the ladder, its stub opens it |
| AGL \| MSL in the dock | in the wind column, above the switch |
| Right rail: compass, search, zoom, locate, peek, route | top right: compass, Search, Locate, Settings, and with a mouse zoom and Help; top left: the model, Route under it; bottom left: Peek |
| Field hover card: name, key, description | the Field's name as its tooltip (Dry top adds its description); description and key in the Key sheet |
| Model chip filled in its family's colour | glass chip with the model's name |
| Point card's day strip and hour | dropped: the Clock under the card shows both |
| Windgram card | Place sheet: grip, one-row head, charts, 1 day \| 3 days |
| Route strip's size button and folded thumbnail | grip with three heights; folded, the head's verdict and numbers |
| Hover readout: the Field | the wind, then the Field |
| Map credits, bottom right | under the model chip |

The inventory this table condenses, the four render rounds and their reviews
were made in the owner's project thread, outside this repository.

## Consequences

- Dropped with the old timeline, by the owner's call: the held-press day
  preview and the hover ghost. The code that drew day previews from the
  overlays went with them. Escape no longer abandons a scrub; a touch that
  slides up off the tape still takes its press back.
- The Windgram's line of text naming its hour beside the map's is not shown
  in the sheet: the chart marks its hour, the week bar underlines its days and
  the Clock has the map's.
- The Clock's read row names the weekday and day of the month, not the month.
- A short screen is tight: glide on a landscape screen 560 px tall or less has
  no peek, the wind ladder folds to a stub that opens it over
  the map (at 568 × 320 TOL and SFC fold
  into it too), and on a phone on its side an open card covers the map tools.
- The wind column is always in view and each day is a button, so the map
  carries more targets than before (25 against 19 on a phone) and a little
  less of the screen is map (69% against 73% on a 390 × 844 phone).
- On a wide screen the needle stands a third along the tape; at the start of
  the range the tape's first stretch is still empty.
- The Place and Route sheets' grips are 24 px tall across the sheet's width,
  the chart head's buttons 38 × 40 px and the Route sheet's Undo and Close
  42 × 44 px: the Field dock above and the chart below keep their room.
- The folded wind ladder's stub is 32 px tall.
- One pull request replaced the shell, against the redesign track's small
  pull requests ([review.md](../review.md)). A regression is a revert of that
  one change only until `main` moves on under it; after that it is a fix
  forward.

## Revisit triggers

- Pilots flying with the build miss a dropped timeline feature.
- Phones on their side become a walked role's main posture.
- A second shell layout (tablet split view, a native wrapper) needs different
  placement: the `shell` layer is where it would go.
