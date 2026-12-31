# `@av/charts`

Draws the Windgram and the Sounding of a place, and the values at a position in
them.

```tsx
import { AirValues, sky, sounding } from '@av/charts';

const { still, now } = sky(view, { t, z, w, h, open: 1, shown: { from: 0, span: 1 }, change: null });
const svg = sounding(view, { t, z, w, h });
<AirValues reader={view} day={view.airOn(0)} hour={13} z={z} />;
```

`t` is in hours since midnight today at the place, `z` in metres above the sea, and
`w` and `h` in px. A [`View`](src/view.ts) has the place, its hours and the pilot's
units and limits.

`now` lies over `still` and is the only part that changes within a day.

The page loads `@av/charts/charts.css` with those of `@av/tokens`, `@av/sky` and
`@av/ui`, and has `data-look="light"` or `"dark"` around the drawing.
