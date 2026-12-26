/**
 * Data that the design uses and that no server supplies yet. The methods in `live/` return `unserved('…')` for them, and the app shows an
 * area without data. To add one: serve the data, return it in `live/`, and delete the row here. The compiler then reports every use.
 *
 * Smaller gaps are null within an answer: gusts at launch height (served only 10 m above the ground of the model), lightning outside of
 * the United States (only RRFS has it), and visibility at a launch from models without it (all but GFS and RRFS). The search has launches and the towns near them, but no summits and no small villages.
 */
export const GAPS = {
  'map-days': 'Map layers after the last map hour (`mapEndHour` in models.json)',
  'launch-weeks':
    'The calls of every launch for a week, one small file per run. Until then the time bar uses the central launch',
  lifts: 'Lift stations near a launch. OpenStreetMap has them, but the build drops them',
  landings: 'Landing fields and the wind there. `scripts/sites.ts` keeps launches only',
  'live-wind': 'Measured wind where the Stations project has no agreement, such as Holfuy in Europe',
  'airspace-hours': 'Activation times of airspace. The build drops them',
  layer:
    'A map layer that neither the finest model nor one with cells up to twice as large has. Visibility can be from any model',
  wave: 'Mountain wave where no model with a grid of 3.5 km or finer runs. In the Alps the finest is ICON-EU with 7 km',
  meeting: 'Convergence lines from grids wider than 12 km, such as GFS',
  areas: 'Offline areas. The code is in `features/packs` of v1 and has to move into a package first',
  archive: 'Forecasts older than the stored runs'
} as const;
export type GapId = keyof typeof GAPS;
