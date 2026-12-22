# `@av/windgram`

Renders the point Windgram, Sounding (Skew-T), Meteogram, route profile, and
scalar fallback chart.

```ts
import { disposePointWindgram, renderPointWindgram } from '@av/windgram';

const update = renderPointWindgram(pointBody, { frames, siteTerrain }, build, {
  point, frameId, unitSystem, totalFrames, loading, onFrame: id => selectFrame(id)
});
update(nextFrameId);
disposePointWindgram(pointBody);
```

## Entry points

- [`@av/windgram`](src/index.ts): `renderPointWindgram`, `disposePointWindgram`,
  and chart helpers.
- [`@av/windgram/launch-deck`](src/launch-deck.ts): synchronized Windgram,
  Meteogram, and Sounding charts for `/launches/<slug>`.
- [`@av/windgram/route-section`](src/route-section.ts): route planner elevation
  and lift profile.
- [`@av/windgram/wind-barb`](src/wind-barb.ts): shared barb geometry for map and
  route charts.
- [`@av/windgram/sky`](src/sky.ts) classifies weather symbols and builds shared
  day/night vector shapes for the Meteogram, point card, and launch page.
- [`@av/windgram/glyphs`](src/windgram-glyphs.ts) supplies chart marks to the preview.
- [`@av/windgram/airspace`](src/airspace-limit.ts) resolves published limits
  for charts and the point card.
- [`@av/windgram/fixtures`](src/fixtures/gallery.ts) renders synthetic and recorded
  forecasts from the chart key's **Examples** link.

## Module layout

- **Panel & conversion**:
  - [`point-windgram.ts`](src/point-windgram.ts): panel lifecycle; displays
    sampled AGL/MSL lift while profiles load and follows the selected hour.
  - [`scalar-point.ts`](src/scalar-point.ts): fallback chart for builds without
    native profiles.
  - [`from-av-profile.ts`](src/from-av-profile.ts): converts validated frames
    into a site forecast.
- **Scenes**: [`windgram-view.ts`](src/windgram-view.ts) builds one day;
  [`windgram-stitched.ts`](src/windgram-stitched.ts) joins cached
  [day panels](src/windgram-stitched-panel.ts).
- **Fields**: [`windgram-climb.ts`](src/windgram-climb.ts) (thermal dome),
  [`windgram-clouds.ts`](src/windgram-clouds.ts) (cloud layers and sky cover
  strip), and [`windgram-atmosphere.ts`](src/windgram-atmosphere.ts)
  (inversions, model ascent, humidity decks), contoured by
  [`windgram-isobands.ts`](src/windgram-isobands.ts) on `d3-contour`.
- **Drawing**: [`windgram-chart.ts`](src/windgram-chart.ts) (SVG),
  [`windgram-key.ts`](src/windgram-key.ts) (legend; chips from
  [`key-markup.ts`](src/key-markup.ts) in the host's key classes, preview
  `ui/key.css`, inside a host `.pop` popover),
  [`windgram-cloud-svg.ts`](src/windgram-cloud-svg.ts) (merged Cu/OD spans),
  [`windgram-inspector.ts`](src/windgram-inspector.ts) (cursor depth/gaps), and
  [`windgram-airspace.ts`](src/windgram-airspace.ts) (airspace floors, ceilings,
  and tags).
- **Interaction**: [`windgram-dom.ts`](src/windgram-dom.ts) (mount),
  [`windgram-interaction.ts`](src/windgram-interaction.ts) (pointer and keys),
  and [`windgram-callout-tile.ts`](src/windgram-callout-tile.ts) (hover tile).
- **Alternate views**: [`sounding.ts`](src/sounding.ts) and
  [`sounding-physics.ts`](src/sounding-physics.ts) (lazy Skew-T for the selected
  hour); [`meteogram.ts`](src/meteogram.ts) (temperature, dew point, pressure,
  precipitation, wind, gusts, and sky cover).

Add synthetic cases to [`scenarios.ts`](src/fixtures/scenarios.ts) and recorded
days to [`real.ts`](src/fixtures/real.ts). `VARIANTS` in
[`gallery.ts`](src/fixtures/gallery.ts) controls units, height range and theme.

```sh
pnpm test packages/windgram
```
