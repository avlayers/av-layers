/**
 * Data that the design uses and that no server supplies yet. The methods in `live/` return `unserved('…')` for them, and the app shows an
 * area without data. To add one: serve the data, return it in `live/`, and delete the row here. The compiler then reports every use.
 *
 * Smaller gaps are null within an answer: gusts at launch height (served only 10 m above the ground of the model) and lightning outside of
 * the United States (only RRFS has it). The search has launches and the towns near them, but no summits and no small villages.
 */
export const GAPS = {
  'map-days': 'Map colours and wind after the last map hour (`mapEndHour` in models.json)',
  'launch-weeks':
    'The bar of all launches in view, for now it speaks for the one in the middle, and the arrow beside a day that turned (a small file of every launch per run)',
  lifts: 'Lift stations near a launch (OpenStreetMap has them; the build does not keep them)',
  landings:
    'Landing fields (`scripts/sites.ts` keeps launches only). The marks of the map then need the wind there too',
  'live-wind': 'Live wind where the Stations project has no agreement (Holfuy in Europe)',
  'airspace-hours': 'When an airspace is active (the build drops activation times)',
  sight: 'Visibility from models without it (ICON-EU, ICON, HRDPS)',
  layer: 'A layer of the map that the chosen model does not have',
  wave: 'Mountain wave where no model with a grid of 3.5 km or finer runs (the Alps have ICON-EU at 7 km)',
  meeting: 'Lines where winds meet from grids wider than 12 km (GFS and other global models smear them out)',
  areas: 'Areas kept for no signal (the old app has them in `features/packs`; that code moves into a package first)',
  archive: 'Forecasts older than the retained runs'
} as const;
export type GapId = keyof typeof GAPS;
