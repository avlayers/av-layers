# Map themes

A theme is a data record (`ThemeRecord` in `theme.ts`): basemap paint tokens,
lift and rain colour ramps and encodings, cloud style, isobar and rain-edge
colours, legend swatches, and `remap` (false draws the published
server palette unchanged).

- One file per theme: `stone.ts`, `slate.ts`, `chart.ts`, `classic.ts`.
- `registry.ts` lists them in picker order (the first is the default) and maps
  retired ids from old links (`alabaster`, `convergence`, `blueprint`,
  `cockpit`) to kept ones.
- `palette.ts` derives colour ramps and legends from a record.
- `windgram.ts` lists the chart themes: Paper, Navy and Window.

With satellite imagery on, the map draws with Slate's record under any theme
(`effectiveMapTheme` in [basemap.ts](../features/map/basemap.ts)).

Launch pages use the picker labels, chrome and airspace colours. Register
each theme in `THEME_PICKER`, its raster ramp in `LIFT` and map paint in `PAINT`.
For visual changes, update the [fingerprints](../features/map/theme-golden.test.ts) with
`UPDATE_THEME_GOLDEN=1 pnpm vitest run theme-golden`.
