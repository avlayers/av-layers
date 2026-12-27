/**
 * Data that the design uses and that no server supplies yet. The methods in `live/` return `unserved('…')` for them, and the app shows an
 * area without data. To add one: serve the data, return it in `live/`, and delete the row here. The compiler then reports every use.
 *
 * Smaller gaps are null within an answer: gusts at launch height (served only 10 m above the ground of the model), lightning outside of
 * the United States (only RRFS has it), and visibility at a launch from models without it (all but GFS and RRFS). The search has launches and the towns near them, but no summits and no small villages.
 */
export type GapId =
  /** Map layers after the last map hour, `mapEndHour` in models.json. Issue 1546. */
  | 'map-days'
  /**
   * The week of every launch in small files. Until then each row of a list loads a whole forecast, the time bar uses the central launch, and
   * every cell with a launch is a request for each hour. Issue 1545.
   */
  | 'launch-weeks'
  /** Activation times of airspace. The build drops them. */
  | 'airspace-hours'
  /** A map layer that neither the finest model nor one with cells up to twice as large has. Visibility can be from any model. */
  | 'layer'
  /** Mountain wave where no model with a grid of 3.5 km or finer runs. */
  | 'wave'
  /** Convergence lines from grids wider than 12 km, such as GFS. */
  | 'meeting'
  /** Offline areas. The code is in `features/packs` of v1 and has to move into a package first. */
  | 'areas'
  /** Forecasts older than the stored runs. */
  | 'archive';
