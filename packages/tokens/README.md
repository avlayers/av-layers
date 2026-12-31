# `@av/tokens`

Colours, sizes, motion, colour scales and icons of the [web app](../../apps/web/README.md).

```css
color: var(--wm-ink);
```

```ts
import { mapStyle, scales } from '@av/tokens'; // canvas and WebGL
import { icons } from '@av/tokens/icons';
```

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
