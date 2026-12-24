# `@av/tokens`

Colours, sizes, motion, colour scales and icons of the web app, once.

```ts
import { light, scales } from '@av/tokens';
import { icons } from '@av/tokens/icons';
```

A stylesheet reads `var(--wm-ink)`, a painter reads `light.ink`. `pnpm tokens`
writes [tokens.css](tokens.css) from [tokens.ts](src/tokens.ts); a test fails
while the two differ, and while any text falls under a contrast of 4.5:1.

- [tokens.ts](src/tokens.ts): every colour in a light and a dark look, type,
  spacing, layers and motion. `data-look` switches, for the page or one card in it.
- [scales.ts](src/scales.ts): steps and colours of the map layers.
- [icons.ts](src/icons.ts): every sign, 24 units square, one picture for one
  meaning.
