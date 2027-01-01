# `@av/tokens`

Colours, sizes, motion, colour scales and icons of the [web app](../../apps/web/README.md).

```css
color: var(--wm-ink);
```

```ts
import { mapStyle, scales } from '@av/tokens'; // canvas and WebGL
import { icons } from '@av/tokens/icons'; // by name: the icons that the first paint may draw
import { paneIcons } from '@av/tokens/pane-icons'; // by art: icons that only panes and pages draw
```

`Icon` and the other controls take an `IconRef`: a name of `icons` or an art of
`paneIcons`. An icon that anything in the v2 entry may draw goes in `icons`; one
that only a pane or a page draws goes in `paneIcons`, so the entry carries none of
them; `chartIcons` are the ones the charts draw. A first-paint use by name fails
the type check; an import of `paneIcons` from first-paint code is caught by the
entry JS budget of apps/web in [budgets.ts](../../budgets.ts).

The TypeScript is the source, and `pnpm tokens` writes the stylesheet from it. A
test fails if the stylesheet is out of date, or if text has a contrast below 4.5:1
on its surface.

`data-look` switches the look of the page or of a part of it. `data-verdict` and
`data-lift` colour an element by its call or its climb rate. Text on a climb
colour stands on `--lift-chip`, which is darker than `--lift` where white text
needs it.

To add a colour, give it a value for the light and the dark look. To add a map
style, add it to `LANDS` and to
`THEMES` of [`@av/state`](../state/src/design.ts), which reads links and
settings by these names. The compiler asks for its name in the picker.
