# `@av/tokens`

Colours, sizes, motion, colour scales and icons of the [web app](../../apps/web/README.md).

```css
color: var(--wm-ink);
```

```ts
import { mapStyle, scales } from '@av/tokens'; // canvas and WebGL
import { icons } from '@av/tokens/icons';
```

`pnpm tokens` writes [tokens.css](tokens.css). A test fails if the file is out
of date, or if text has a contrast below 4.5:1 on its surface.

- [theme.ts](src/theme.ts): colours by purpose, for the light and the dark look.
  `data-look` switches the look of the page or of a part of it.
- [sizes.ts](src/sizes.ts): type, spacing, radii, layers and motion.
- [scales.ts](src/scales.ts): thresholds and colours of the map layers.
- [map.ts](src/map.ts), [land.ts](src/land.ts): styles for the canvases of the map.
- [relief.ts](src/relief.ts): objects and light of the 3D view.
- [icons.ts](src/icons.ts): icons on a grid of 24 units.
- [color.ts](src/color.ts): `rgb` and `fade`. Translucent colours are derived from
  the opaque ones.
- [css.ts](src/css.ts): writes the stylesheet. `data-verdict` and `data-lift` set
  the colours of an element from its call or its climb rate.

## Add a colour

Add a row to `theme.ts` with its value for both looks and run `pnpm tokens`.
ESLint rejects colours in TypeScript, stylelint colours and font sizes in
stylesheets.

## Add a map style

Add an entry to `LANDS` in [land.ts](src/land.ts). The compiler asks for its name
in the picker.
