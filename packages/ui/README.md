# `@av/ui`

Buttons, sliders, icons, marks and the movement of a pane.

```tsx
import { Blank, Fab, Mark } from '@av/ui';

<Fab act="layers" icon="layers" label="Layers" />
<Mark kind="ok" soft />
<Blank icon="globe" label="No forecast for this location" />
```

- [controls.tsx](src/controls.tsx): components. `act` is a command of the app.
  `label` is for screen readers and appears after a long press.
- [signs.ts](src/signs.ts): icons and marks as SVG text, for drawings.
- [pane.ts](src/pane.ts): stops, resistance and spring of a pane.
- [svg.tsx](src/svg.tsx): puts SVG text on the page. The only place that sets HTML.
- [styles/controls.css](src/styles/controls.css), [styles/signs.css](src/styles/signs.css):
  the stylesheets of the components.
