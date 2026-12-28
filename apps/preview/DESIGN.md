# Preview design system

Chrome is tokens, primitive classes and per-view CSS in cascade layers.
Compare chrome changes with `pnpm preview:screens`. User roles, decision gates and
review seams live in [pilot workflows](../../docs/pilots.md).

## Layers and files

[`src/styles/index.css`](src/styles/index.css) declares the order first, on
both pages:

| Layer | Holds | Files |
|---|---|---|
| `reset` | `box-sizing` | `styles/index.css` |
| `vendor` | MapLibre | `features/map/maplibre.css` |
| `tokens` | `--av-*` values | `styles/tokens.css` |
| `base` | focus ring, element defaults, reduced motion | `styles/base.css`, `styles/app.css` |
| `ui` | primitives | `ui/<primitive>.css` |
| `features` | one sheet beside each view, Windgram sheets | `features/**.css`, `src/app-layout.css`, `app/first-visit.css` |
| `shell` | where each view sits on screen, and the shell's own controls (classes `sh-*`, the Clock's `ck-*`) | `shell/*.css`; `sheets.css` loads with the sheets. `point-wind-ribbon.css` and `snowglobe.css` add a `shell` block |
| `utilities` | single-purpose classes (`.glass`, `.sr-only`) | `styles/utilities.css` |

A later layer wins regardless of specificity. A view sheet wraps itself in
`@layer features { … }`; `@av/windgram` wraps its adopted sheets the same way.
`!important` appears only in `base.css`.

One sheet owns each fact. A view's look (its sizes, type, colours, the rows of
its menu) lives in the sheet beside it; `shell.css` sets only where the view
sits and how much room it gets, so no rule there repeats a property its view
sheet sets. `features/controls/sheet-rows.css` and `key.css` hold the rows of
the sheets and the Key sheet's own layout, and load with the sheets.

## Tokens

New values come from [`tokens.css`](src/styles/tokens.css). Light sits on `:root`
and `#app`; `#app[data-chrome="dark"]` overrides colours only, and no other
sheet reads `data-chrome`. The Windgram package's controls read `--av-wg-*`;
`tokens.css` maps each to an app token, so they follow the theme. Its Window
chart theme and sky glyphs read app tokens with a fallback.

Every token has a reader. Add one when a second rule needs the value: name it
by role (`warn`), give a colour a dark value, and read it in the same change.
A token that holds in both themes (`--av-playhead`) says so in a comment; a lone value stays in its rule.
Data colours (lift ramps, barb speeds, tiers) stay in their records; a view
passes them as `--swatch-bg` and `--swatch-ink`.

## Primitives

The contract is a class plus ARIA and data attributes. TSX and imperative
islands write the same markup. A primitive lands with its first caller.

| Primitive | Markup | Variants | State |
|---|---|---|---|
| Glyph | `svg.glyph` from [`ui/glyphs.ts`](src/ui/glyphs.ts) | `width`, `height` | `aria-hidden` |
| Toast | `p.toast` > `svg.toast-glyph` + text | `data-tone="info\|warn\|error\|busy"` | `role=status\|alert`, `hidden` |
| Popover | `details.pop` > `summary` + `div.pop-body` | view places the body and sets its `max-height` to the room it opens into | `open` |
| Key | `p.key-title`, `div.key-ramp[data-banded]` > `div.key-stop`, `div.mini-scale-block` > `p.mini-scale-label` + `div.mini-scale-row` > `span.mini-chip`, `.key-action` ([`ui/key.css`](src/ui/key.css), imported by each page that shows a key: the Key sheet, the Windgram load, the launch page, the examples sheet) | chart keys put the chart's own swatch `svg.windgram` in a chip | — |
| Switch | `[role=switch]` > `span.switch` | — | `aria-checked`, `aria-disabled` |
| Sheet | `div.sh-scrim` + `section.sh-sheet[role=dialog][aria-modal=true]` > `header.sh-sheet-head` + `div.sh-sheet-body` ([`shell/sheets.tsx`](src/shell/sheets.tsx)) | `data-rail`: drops beside the right rail on a wide screen | mounted while open; Tab trapped inside; focus returns to its opener |

`ui/glyphs.ts` owns every chrome glyph: `<Glyph id="close" width={12} height={12} />`
in TSX, `glyphHtml('tol', { width: 11, height: 11 })` in islands. Records name
glyph ids. Windgram chart glyphs stay in `@av/windgram`.

A TSX component wraps a primitive once two TSX callers share it and it adds
more than the class.

## State

- State lives in ARIA and data attributes (`aria-pressed`, `aria-busy`,
  `aria-disabled`, `hidden`, `data-tone`, `data-elsewhere`). Classes name
  things; selectors use classes and attributes.
- A boolean data attribute is present or absent (`data-collapsed=""`,
  `[data-collapsed]`); an enum one holds its value (`data-tone="warn"`).
- Selected or on: accent fill. Disabled: `opacity: var(--av-disabled)`.
- Focus: `base.css` draws `:focus-visible` in `--av-focus`. Inside a clipping
  box, or on the full-bleed map canvas, a rule sets
  `outline-offset: var(--av-focus-inset)`. A control inside a drawn box
  (`.as-picker`, `.glide-section`) puts the ring on the box.
- Motion: `base.css` stops every animation and transition under reduced
  motion; a busy control keeps a static cue.
- Hit areas: `styles/app.css` pads map buttons and summaries to `--av-hit` (44 px)
  with `::before`. Where neighbours touch, a view trims the pad so they split
  the gap. Windgram hour bars, 3 px apart, keep their box. Keep `overflow`
  visible on a control's ancestors so the pad stays whole.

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

Scripts read their queries from [`platform/layout.ts`](src/platform/layout.ts).

## Popovers and dismissal

[`app/dismiss-stack.ts`](src/app/dismiss-stack.ts) keeps one stack: Escape or
a press outside closes the top popover (`details.pop`) and returns focus.
Opening a popover closes the others outside it, and a control marked
`data-dismiss` closes the popover holding it. A layer that is no `<details>`
(a sheet, the launch search) joins with `register(el, close)`; a sheet passes
`modal`, so the press that closes it does nothing to the map under it.
The map page's document `keydown` and `pointerdown` listeners live there, in
[`app/shortcuts.ts`](src/app/shortcuts.ts) (which also hands the open route
planner its undo and delete keys), in [`shell/sheets.tsx`](src/shell/sheets.tsx)
(Tab trapping while a modal sheet is open) and in
[`shell/hour-loupe.tsx`](src/shell/hour-loupe.tsx) (the finger it follows).

Stacking follows the `--av-z-*` ladder in
[`tokens.css`](src/styles/tokens.css); chrome holding an open popover rises
with `:has([open])`. Chrome keeps clear of the right column with
`--rail-inset` and `--rail-clearance`, and of the dock with
`--dock-clearance`.

## Models, views, commands

- A model (`*-model.ts`) is pure and tested in Node: labels, lists, notes.
- A view (TSX) takes `{ store, commands }`, reads its store slice, formats,
  and calls `PreviewCommands`. `app.tsx` only lays the views out.
- DOM side effects of a choice (closing its popover) belong to the dismiss
  stack.
- Imperative islands (`shell/clock.ts`, `map-reticle.ts`, `map-readout.ts`,
  `route-editor.ts`, `north-compass.ts`, `snowglobe-gl.ts`) stay imperative where
  per-frame cost matters. Only `map-reticle.ts`, `map-readout.ts` and `route-editor.ts` set `innerHTML`
  ([ESLint](../../eslint.config.mjs)).

## Rules

- Read tokens from `tokens.css` for colours, sizes, and durations.
- Place each view's CSS beside it in `@layer features` (`index.tsx` imports
  chrome sheets; lazy features import their own).
- Express state via ARIA and `data-*` attributes.
- Render icons via `Glyph` or `glyphHtml`.
- Check `pnpm preview:screens` and the [CSS budget](vite.config.ts); raise a
  budget only with a measurement.

## Checks

`pnpm lint` runs two static checks:

- [stylelint](../../stylelint.config.mjs): requires colours through `var(`,
  forbids ID selectors and `.is-*` classes, restricts `data-chrome` and raw
  colours to `tokens.css`, restricts `!important` to `base.css`, and enforces
  the breakpoint table.
- [ESLint](../../eslint.config.mjs): restricts `innerHTML` to imperative
  islands, requires JSX `style` to be an object literal of custom properties,
  caps JSX text at 8 words, and caps titles at 40 characters.

`pnpm preview:screens` probes every button, summary and link button for a
44 px target: 21.5 px from its centre on each axis it reaches itself or a
neighbour in a `[role=group]`, `aside` or `section` holding both, and no other
control's pad covers its centre. Exempt: MapLibre's controls, inline
disclosures and text links, `.sr-only`, and the Windgram key at the foot of its
scroll box.

## Copy

Show state with colour, glyphs, arrows and position; words only when nothing
visual can carry it. Sentence case; labels up to three words; titles and toasts up to 40
characters, without em-dash clauses; keys named with `aria-keyshortcuts`. No
disclaimers and no "X, not Y" contrasts: [AGENTS.md](../../AGENTS.md#ui-text)
owns the rule and `pnpm lint` enforces its common patterns.

## Targets

- Selector specificity at most `0,2,0`.
- `font-size`, `border-radius`, `z-index` and transition durations through
  `var(`; most values have one reader.
