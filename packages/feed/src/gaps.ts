/**
 * What the design shows and no server supplies yet. The screens draw these as blank spots.
 * To fill one: serve the data, return it from the matching door in `live/`, delete the row. The compiler then points at every use.
 */
export const GAPS = {
  'map-days': 'Map colours and wind after the last map hour (`mapEndHour` in models.json)',
  'launch-weeks':
    'The bar of all launches in view, for now it speaks for the one in the middle, and the arrow beside a day that turned (a small file of every launch per run)',
  lifts: 'Lift stations near a launch (OpenStreetMap has them; the build does not keep them)',
  landings:
    'Landing fields (`scripts/sites.ts` keeps launches only). The marks of the map then need the wind there too',
  'live-wind': 'Live wind where the Stations project has no agreement (Holfuy in Europe)',
  'launch-gust': 'Gusts at launch height (served 10 m above the model ground)',
  summits: 'Summits and small villages in search (the index holds launches and the towns near them)',
  'airspace-hours': 'When an airspace is active (the build drops activation times)',
  sight: 'Visibility from models without it (ICON-EU, ICON, HRDPS)',
  layer: 'A layer of the map that the chosen model does not have',
  wave: 'Mountain wave where no model with a grid of 3.5 km or finer runs (the Alps have ICON-EU at 7 km)',
  meeting: 'Lines where winds meet from grids wider than 12 km (GFS and other global models smear them out)',
  lightning: 'Lightning outside the United States (RRFS alone has it)',
  areas: 'Areas kept for no signal (the old app has them in `features/packs`; that code moves into a package first)',
  archive: 'Forecasts older than the retained runs'
} as const;
export type GapId = keyof typeof GAPS;
