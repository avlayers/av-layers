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
  on first open.
- The old shell was deleted in the same change: the compact timeline, the
  Field row, the `⋯` menu, the wind slider and their tests.
- Controllers keep finding their hosts by id (`#map`, `#compact-timeline`,
  `#point-summary`, `#point-card`, `#route-host`, `#packs-host`, …), so
  features did not change with the shell.
- Shell styles sit in their own cascade layer, `shell`, after `features`
  ([DESIGN.md](../../apps/preview/DESIGN.md#layers)): the shell places and
  restyles feature views without specificity fights. Shell classes carry
  `sh-`, the Clock's `ck-`.
- The sheets have their own bundle budget row
  ([preview-performance.md](../preview-performance.md)).

## Consequences

- Dropped with the old timeline, by the owner's call: the held-press day
  preview, the hover ghost, the 3★+ bracket and the afternoon link. The code
  that drew day previews from the overlays went with them.
- A phone on its side is tight: under about 370 px of height the wind ladder
  folds to its ends and switch, and an open card covers the map tools.
- On a wide screen the Clock's left half is empty at the start of the range.
- One pull request replaced the shell, so a regression is a revert of that
  one change.

## Revisit triggers

- Pilots flying with the build miss a dropped timeline feature.
- Phones on their side become a walked role's main posture.
- A second shell layout (tablet split view, a native wrapper) needs different
  placement: the `shell` layer is where it would go.
