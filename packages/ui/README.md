# `@av/ui`

Buttons, marks, blank spots and the movement of a pane.

```tsx
import { Blank, Fab, Mark, Svg } from '@av/ui';

<Fab act="layers" icon="layers" label="Layers" />
<Mark kind="ok" soft />
<Blank icon="flag" label="Landings are not served yet" />
```

- [controls.tsx](src/controls.tsx): components. `act` names a command of the
  app, `label` is read aloud and shown to a finger that waits.
- [signs.ts](src/signs.ts): the same signs as SVG text, for drawings.
- [pane.ts](src/pane.ts): stops, stretch and spring of a sheet under a thumb.
- [svg.tsx](src/svg.tsx): the one place that writes HTML.
