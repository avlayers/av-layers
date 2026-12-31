# `@av/ui`

Buttons, sliders, icons, marks and the movement of a pane.

```tsx
import { Blank, Fab, Mark } from '@av/ui';

<Fab act="layers" icon="layers" label="Layers" />
<Mark kind="ok" soft />
<Blank icon="globe" label="No forecast for this location" />
```

`act` is a command of [`@av/state`](../state/src/commands.ts). `label` is for screen readers and appears after a
long press.
