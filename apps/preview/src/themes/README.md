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

The launch page uses the picker and airspace colours without loading map paint.
Register a new theme’s chrome in `THEME_PICKER` and its full record in `PAINT`
in `registry.ts`. For intentional visual changes, regenerate fingerprints in
`features/map/theme-golden.test.ts` with
`UPDATE_THEME_GOLDEN=1 pnpm vitest run theme-golden`.
