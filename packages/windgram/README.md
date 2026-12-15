# `@av/windgram`

Mount a point popup with sampled map lift and the native atmospheric chart.

```ts
import { disposePointWindgram, renderPointWindgram } from '@av/windgram';

const update = renderPointWindgram(pointBody, { frames }, build, {
  point, frameId, unitSystem, totalFrames, loading, onFrame: id => selectFrame(id)
});
update(nextFrameId);
disposePointWindgram(pointBody);
```

Pass each loader progress result to `renderPointWindgram`. The lift readout uses
the sampled AGL and MSL values while the profile loads. The MSL chart shows native
levels above model ground and preserves map lift below it. The scalar chart
covers builds that publish no native profiles. The chart follows the selected
hour. CAPE and gust labels follow the pinned layer descriptors.

[`point-windgram.ts`](src/point-windgram.ts) owns the panel and its lifecycle.
[`scalar-point.ts`](src/scalar-point.ts) renders the scalar fallback.

[`from-av-profile.ts`](src/from-av-profile.ts) converts validated frames into a site forecast.

Chart modules each own one concern:

- Scenes: [`windgram-view.ts`](src/windgram-view.ts) builds one day;
  [`windgram-stitched.ts`](src/windgram-stitched.ts) joins cached
  [day panels](src/windgram-stitched-panel.ts).
- Fields: [`windgram-climb.ts`](src/windgram-climb.ts) (thermal dome),
  [`windgram-clouds.ts`](src/windgram-clouds.ts) (cloud layers per hour and the
  sky cover strip from model total cloud), and
  [`windgram-atmosphere.ts`](src/windgram-atmosphere.ts) (inversions, model ascent,
  humidity cloud decks), contoured by [`windgram-isobands.ts`](src/windgram-isobands.ts) on `d3-contour`.
- Drawing: [`windgram-chart.ts`](src/windgram-chart.ts) writes the SVG and
  [`windgram-key.ts`](src/windgram-key.ts) the legend.
  [`windgram-cloud-svg.ts`](src/windgram-cloud-svg.ts) joins overlapping Cu or OD
  intervals within a day. The height switch reveals tops above the soaring range.
  [`windgram-inspector.ts`](src/windgram-inspector.ts) counts distinct spans and
  supplies layer depth and gaps to the cursor.
  [`windgram-airspace.ts`](src/windgram-airspace.ts) draws the `airspace` option's floors, ceilings and tags on
  this chart, and the route profile's airspace, named only in its cursor's readout.
- Interaction: [`windgram-dom.ts`](src/windgram-dom.ts) mounts the chart;
  [`windgram-interaction.ts`](src/windgram-interaction.ts) handles pointer and keys;
  [`windgram-callout-tile.ts`](src/windgram-callout-tile.ts) paints the hover tile.

The bar's Sounding button swaps the chart for a skew-T of the selected hour
([`sounding.ts`](src/sounding.ts), loaded on first use): air, dew point and the
surface parcel the lift model starts at the drawn ground
([`sounding-physics.ts`](src/sounding-physics.ts)), with the chart's top of lift
and cloud base. The Meteogram button swaps in [`meteogram.ts`](src/meteogram.ts)
(temperature, dew point, pressure, precipitation, wind, gusts and sky cover).
[`launch-deck.ts`](src/launch-deck.ts) (`@av/windgram/launch-deck`) mounts
synchronized Windgram, Meteogram and Sounding charts together on `/launches/<slug>`.

[`route-section.ts`](src/route-section.ts) (`@av/windgram/route-section`) draws the
route planner's profile; [`wind-barb.ts`](src/wind-barb.ts) (`@av/windgram/wind-barb`)
holds the barb geometry the map and route share.

[`fixtures/`](src/fixtures/gallery.ts) draws synthetic soundings of common weather
situations (`@av/windgram/fixtures`); the chart key's **Examples** link opens it.
Add a scenario to [`scenarios.ts`](src/fixtures/scenarios.ts) and a display axis to
`VARIANTS` in the gallery.
