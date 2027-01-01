# Preview design system

The styles, state and structure of v1. `pnpm lint` checks colours, state classes,
breakpoints and `innerHTML`. `pnpm smoke:resume` checks tap areas and actions
in Chromium. `pnpm preview:screens` compares the map page with `main`.
[Pilot workflows](../../docs/pilots.md) says who the app serves,
[AGENTS.md](../../AGENTS.md#ui-text) how its text reads.

## Layers

| Cascade layer | Holds |
|---|---|
| `reset` | `box-sizing` |
| `vendor` | MapLibre |
| `tokens` | `--av-*` values |
| `base` | Focus ring, element defaults, reduced motion |
| `ui` | Primitives |
| `features` | How a view looks: sizes, type, colours, the rows of its menu |
| `shell` | Where each view sits and how much room it gets, and the shell's own controls |
| `utilities` | Single-purpose classes such as `.glass` and `.sr-only` |

A later layer wins whatever the specificity; aim for `0,2,0` or below. A view keeps its
styles beside it and wraps them in its layer. The shell positions a view and leaves its
look alone.

## Tokens

Colours come from tokens, and so does any other value that two rules share. A lone value
stays in its rule. Name a token by role (`warn`), and give a colour its dark value in the
same change. The dark theme overrides colours only.

Colours of data, such as lift ramps and barb speeds, stay in their records. A view
passes them on as `--swatch-bg` and `--swatch-ink`.

## Primitives

A primitive is a class with ARIA and data attributes, so TSX and imperative islands
write the same markup. It lands with its first caller. A TSX component wraps it once two
TSX callers share more than the class.

| Primitive | Markup | Variants | State |
|---|---|---|---|
| Glyph | `Glyph` in TSX, `glyphHtml` in islands | `width`, `height` | `aria-hidden` |
| Toast | `p.toast` > `svg.toast-glyph` + text | `data-tone="info\|warn\|error\|busy"` | `role=status\|alert`, `hidden` |
| Map panel | `section.map-panel` | Airspace and Glide share the border, shadow, scrolling and tabular figures. Each owns its background and geometry. | — |
| Popover | `details.pop` > `summary` + `div.pop-body` | The view places the body and limits its height to the room it opens into | `open` |
| Key | `p.key-title`, `div.key-ramp[data-banded]` > `div.key-stop`, `div.mini-scale-block` > `p.mini-scale-label` + `div.mini-scale-row` > `span.mini-chip`, `.key-action` | Chart keys put the chart's own swatch in a chip | — |
| Switch | `[role=switch]` > `span.switch` | — | `aria-checked`, `aria-disabled` |
| Sheet | `div.sh-scrim` + `section.sh-sheet[role=dialog][aria-modal=true]` > `header.sh-sheet-head` + `div.sh-sheet-body` | `data-rail`: beside the right rail on a wide screen | Mounted while open. Tab stays inside, focus returns to the opener |

## State

- State lives in ARIA and data attributes. Classes name things.
- A boolean data attribute is present or absent. An enum one holds its value.
- Selected or on: accent fill. Disabled: `--av-disabled` opacity.
- Focus shows in `--av-focus`. Inside a clipping box or on the map, inset it with
  `--av-focus-inset`. A control inside a drawn box puts the ring on the box.
- Reduced motion stops every animation, so a busy control keeps a static cue.
- Each action owns a 44 px target (`--av-hit`). Give adjacent actions separate cells.
  Check that a tap on the edge does the same thing as a tap on the centre, even in a
  scroll container. A neighbouring action in the same group is still a miss.

## Breakpoints

| Name | Query |
|---|---|
| phone | `(max-width: 760px)` |
| wide | `(min-width: 761px)` |
| compact | `(max-width: 520px)` |
| narrow | `(max-width: 400px)` |
| zoom | `(max-width: 299px)`: 200% zoom or the largest text on a phone. Place actions wrap under the name. |
| short | `(max-height: 560px)` |
| zoom short | `(max-height: 420px)`, with zoom. The place and Clock scroll below the model and Route. |
| zoom tall | `(min-height: 330px)`, with narrow. Place actions wrap when the title needs room. |
| landscape | `(max-height: 560px) and (orientation: landscape)` |
| hover | `(hover: hover)` |
| coarse | `(pointer: coarse)` |
| touch | `(hover: none) and (pointer: coarse)` |
| reduced motion | `(prefers-reduced-motion: reduce)` |
| higher contrast | `(prefers-contrast: more)` |
| forced colours | `(forced-colors: active)` |

## Popovers and dismissal

One stack holds everything open. Escape closes the top one and returns focus. A press
outside closes the top popover and every sheet it misses. Opening a popover closes the
others outside it. `data-dismiss` closes the popover around a control. Anything that is
no `<details>` joins with `register(el, close)`; a sheet passes `modal`, so the press
that closes it leaves the map alone.

Stacking follows the `--av-z-*` ladder. Chrome keeps clear of the right column with
`--rail-inset` and `--rail-clearance`, and of the dock with `--dock-clearance`.

## Models, views, commands

- A model is pure and tested in Node: labels, lists, notes.
- The [app](src/app/create-preview-app.ts) wires the store, services and
  commands. [The shell](src/shell/app.tsx) passes read-only
  [`PreviewView`](src/stores/app-store.ts) signals down to features. Narrow
  them with `Pick`. A leaf takes the values it shows and a named callback
  for each action. Keep the writer in the owning controller.
- Derive labels, button state and legends during render. A lazy view
  loads code once and uses the current props each time it draws. Release
  subscriptions on close and ignore old loads after the selection changes.
  See the [frontend conventions](../../AGENTS.md#frontend-conventions).
- Closing the popover of a choice belongs to the dismiss stack.
- The Clock, the map readouts, the route editor and the 3D view stay imperative, because
  they draw every frame while they move. ESLint lists the few that may set `innerHTML`.
