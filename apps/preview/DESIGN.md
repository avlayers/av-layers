# Preview design system

Chrome is tokens, primitive classes and per-view CSS in cascade layers.
Compare every change with `pnpm preview:screens`.

## Layers and files

[`src/styles/index.css`](src/styles/index.css) declares the order first, on
both pages:

| Layer | Holds | Files |
|---|---|---|
| `reset` | `box-sizing` | `styles/index.css` |
| `vendor` | MapLibre | `features/map/maplibre.css` |
| `tokens` | `--av-*` values | `styles/tokens.css` |
| `base` | focus ring, element defaults, reduced motion | `styles/base.css` |
| `ui` | primitives | `ui/<primitive>.css` |
| `features` | one sheet beside each view, Windgram sheets | `features/**.css`, `src/app-layout.css` |
| `utilities` | single-purpose classes (`.glass`, `.sr-only`) | `styles/utilities.css` |

A later layer wins regardless of specificity. A view sheet wraps itself in
`@layer features { … }`; `@av/windgram` wraps its adopted sheets the same way.

## Tokens

New values come from [`tokens.css`](src/styles/tokens.css). Light sits on `:root`
and `#app`; `#app[data-chrome="dark"]` overrides colours only. The Windgram
package reads `--av-wg-*` only; `tokens.css` maps them.

Every token has a reader. Add one when a second rule needs the value: name it
by role (`warn`), give a colour a dark value, and read it in the same change.
Data colours (lift ramps, barb speeds, tiers) stay in their records.

## Primitives

The contract is a class plus ARIA and data attributes. TSX and imperative
islands write the same markup. A primitive lands with its first caller.

| Primitive | Markup | Variants | State |
|---|---|---|---|
| Glyph | `svg.glyph` from [`ui/glyphs.ts`](src/ui/glyphs.ts) | `width`, `height` | `aria-hidden` |
| Toast | `p.toast` > `svg.toast-glyph` + text | `data-tone="info\|warn\|error\|busy"` | `role=status\|alert`, `hidden` |

`ui/glyphs.ts` owns every chrome glyph: `<Glyph id="close" width={12} height={12} />`
in TSX, `glyphHtml('tol', { width: 11, height: 11 })` in islands. Records name
glyph ids. Windgram chart glyphs stay in `@av/windgram`.

A TSX component wraps a primitive once two TSX callers share it.

## State

- New state lives in ARIA and data attributes (`aria-pressed`, `aria-busy`,
  `hidden`, `data-tone`). Classes name things.
- Disabled: `opacity: var(--av-disabled)`.
- Focus: `base.css` draws `:focus-visible` in `--av-focus`. Inside a clipping
  box, or on the full-bleed map canvas, a rule sets
  `outline-offset: var(--av-focus-inset)`; nothing else restyles the ring.
- Motion: `base.css` stops every animation and transition under reduced
  motion; a busy control keeps a static cue.

## Breakpoints

| Name | Query |
|---|---|
| phone | `(max-width: 760px)` |
| wide | `(min-width: 761px)` |
| narrow | `(max-width: 400px)` |
| short | `(max-height: 560px)` |
| hover | `(hover: hover)` |
| touch | `(hover: none) and (pointer: coarse)` |

## Popovers and dismissal

[`app/dismiss-stack.ts`](src/app/dismiss-stack.ts) keeps one stack: Escape or
a press outside closes the top popover and returns focus.

## Models, views, commands

- A model (`*-model.ts`) is pure and tested in Node: labels, lists, notes.
- A view (TSX) reads its store slice, formats, and calls `PreviewCommands`.
- Imperative islands (`timeline-view.ts`, `wind-controls.ts`,
  `map-reticle.ts`, `map-readout.ts`) stay imperative where per-frame cost
  matters. Only they set `innerHTML`.

## Do and don't

- Do read a token; don't write a hex, size or duration in a new rule.
- Do put a view's CSS beside it in `@layer features` and import it from
  `index.tsx`, in the entry chunk; don't import it from a lazy module.
- Do express state as an attribute; don't add a state class.
- Do draw icons with `Glyph` or `glyphHtml`; don't inline an `<svg>` icon.
- Do check `pnpm preview:screens` and the [CSS budget](vite.config.ts); don't
  raise a budget without a measurement.

## Targets (PR B/C)

- Selectors: class and attribute only, at most `0,2,0`; no IDs; `.is-*`
  classes become ARIA or data attributes.
- `!important` only in `base.css`.
- Every literal in existing sheets, `ui/toast.css` included, reads a token.
- Disabled opacity everywhere from `--av-disabled` (timeline, wind controls,
  AGL/MSL and the Ascent switch still use their own).
- Every control's hit area at least 44 px, padded by `::before`.
- Swatches pass data colours as `--swatch-bg` and `--swatch-ink`.
- Every popover is a `details` on the dismiss stack; document `keydown` and
  `pointerdown` listeners live only there and in
  [`app/shortcuts.ts`](src/app/shortcuts.ts). Commands leave DOM side effects
  to primitives.
- Scripts read media queries from [`platform/layout.ts`](src/platform/layout.ts).
- Copy: sentence case; labels up to three words; titles and toasts up to 40
  characters; keys named with `aria-keyshortcuts`.
