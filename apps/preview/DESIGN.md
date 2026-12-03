# Preview design system

Chrome is tokens, a few primitive classes and per-view CSS in cascade layers.
Compare every change with `pnpm preview:screens`.

## Layers and files

[`src/styles/index.css`](src/styles/index.css) declares the order first, on
both pages:

| Layer | Holds | Files |
|---|---|---|
| `reset` | `box-sizing` | `styles/index.css` |
| `vendor` | MapLibre | `features/map/maplibre.css` |
| `tokens` | `--av-*` values | `styles/tokens.css` |
| `base` | focus ring, reduced motion | `styles/base.css` |
| `ui` | primitives | `ui/<primitive>.css` |
| `features` | one sheet beside each view, Windgram sheets | `features/**.css`, `styles/app.css` |
| `utilities` | single-purpose classes (`.glass`) | `styles/utilities.css` |

A later layer wins regardless of specificity. A view sheet wraps itself in
`@layer features { … }`; `@av/windgram` wraps its adopted sheets the same way.
`!important` appears once, in `base.css`, where it must beat every layer.

## Tokens

[`tokens.css`](src/styles/tokens.css) owns every value. Light sits on `:root`
and `#app`; `#app[data-chrome="dark"]` overrides colours only.

- Colour: `surface-{glass,popover,subtle,hover,track,sunken,inverse}`,
  `border`, `border-subtle`, `text`, `text-{strong,muted,inverse}`, `accent`,
  `accent-{border,on}`, `focus`, `scrim`, `hover`, `pressed`, `hazard`, `info`,
  `warn`, `error`, `elsewhere`.
- Scale: `space-1…6`, `radius-{sm,md,lg,pill}`, `text-{2xs,xs,sm,md,lg,xl}`,
  `text-display` (timeline clock), `weight-{regular,strong}`,
  `ctl-{sm,md,lg}`, `hit`, `disabled`, `dur`, `ease`.
- Stacking: `z-{map,rail,dock,pop,toast,modal}`.
- Windgram: the package reads `--av-wg-*` only; `tokens.css` maps them.

Add a token when a second rule needs the value. Name it by role (`warn`), give
it a dark value if it is a colour, and use it in the same change. Data colours
(lift ramps, barb speeds, tiers) stay in their records; a view passes them as
`--swatch-bg` and `--swatch-ink`.

## Primitives

The contract is a class plus ARIA and data attributes. TSX and imperative
islands write the same markup.

| Primitive | Markup | Variants | State |
|---|---|---|---|
| Button | `button.btn` | `data-variant="quiet\|accent"`, `data-size="sm\|lg"` | `disabled`, `aria-busy`, `aria-pressed` |
| Segmented | `div.seg[role=group]` > `button` | `data-size="sm"` | `aria-pressed`; `aria-disabled` + `aria-describedby` |
| Popover | `details.pop` > `summary` + `.pop-body` | `data-side="up\|start\|end"` | `open` |
| Glyph | `svg.glyph` from [`ui/glyphs.ts`](src/ui/glyphs.ts) | `width`, `height` | `aria-hidden` |
| Switch | `button.switch[role=switch]` | | `aria-checked`, `disabled` |
| Pill | `span.pill` | `--swatch-bg`, `--swatch-ink` | |
| Toast | `p.toast` + glyph | `data-tone="info\|warn\|error\|busy"` | `role=status\|alert`, `hidden` |
| Card | `.card` | | |

`ui/glyphs.ts` owns every chrome glyph: `<Glyph id="close" width={12} height={12} />`
in TSX, `glyphHtml('eye', { width: 14, height: 11 })` in islands. Records name
glyph ids. Windgram chart glyphs stay in `@av/windgram`.

A TSX component wraps a primitive once two TSX callers share it.

## State

- State lives in ARIA and data attributes: `aria-pressed`, `aria-checked`,
  `aria-expanded`, `aria-busy`, `aria-disabled`, `hidden`, `data-tone`,
  `data-elsewhere`. Classes name things; `.is-*` classes are retired.
- Selected or on: accent fill. Disabled: `opacity: var(--av-disabled)`.
  A Field the model lacks: the `elsewhere` hatch.
- Every control's hit area is at least `--av-hit`, padded by `::before`.
- Focus: `base.css` draws `:focus-visible` in `--av-focus`. Remove it only
  for a control that draws its own.
- Motion: durations read `--av-dur`. Reduced motion stops every animation and
  transition in `base.css`; a busy control keeps a static cue.

## Selectors and breakpoints

Select by class and attribute, at most two classes deep (`0,2,0`); no IDs.
Markup keeps `id`s for scripts and ARIA.

| Name | Query |
|---|---|
| phone | `(max-width: 760px)` |
| wide | `(min-width: 761px)` |
| narrow | `(max-width: 400px)` |
| short | `(max-height: 560px)` |
| hover | `(hover: hover)` |
| touch | `(hover: none) and (pointer: coarse)` |

Scripts read media queries from [`platform/layout.ts`](src/platform/layout.ts).

## Popovers and dismissal

[`app/dismiss-stack.ts`](src/app/dismiss-stack.ts) keeps one stack: Escape or
a press outside closes the top popover and returns focus. A popover is a
`details` on that stack; any other layer registers with it. Document
`keydown` and `pointerdown` listeners live only there and in
[`app/shortcuts.ts`](src/app/shortcuts.ts).

## Models, views, commands

- A model (`*-model.ts`) is pure and tested in Node: labels, lists, notes.
- A view (TSX) reads its store slice, formats, and calls `PreviewCommands`.
- A command changes the store; DOM side effects live in primitives.
- Imperative islands (`timeline-view.ts`, `wind-controls.ts`,
  `map-reticle.ts`, `map-readout.ts`) stay imperative where per-frame cost
  matters and write the same classes. Only they set `innerHTML`.

## Copy

Sentence case. Labels up to three words; titles and toasts up to 40
characters. Name keys with `aria-keyshortcuts`. Strings stay with their one
user.

## Do and don't

- Do read a token; don't write a hex, size or duration in a view sheet.
- Do put a new view's CSS beside it in `@layer features`; don't grow
  `styles/app.css`.
- Do express state as an attribute; don't add a state class.
- Do draw icons with `Glyph` or `glyphHtml`; don't inline an `<svg>` icon.
- Do check `pnpm preview:screens` and the [CSS budget](vite.config.ts); don't
  raise a budget without a measurement.
