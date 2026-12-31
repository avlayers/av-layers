/**
 * Data that the design uses and that no server supplies yet. The methods in `live/` return `unserved('…')` for them, and the app shows an
 * area without data. To add one: serve the data, return it in `live/`, and delete the row here. The compiler then reports every use.
 *
 * Smaller gaps are null within an answer: gusts at launch height (served only 10 m above the ground of the model), lightning outside of
 * the United States (only `LIGHTNING_MODELS` have it), and visibility at a launch from models without it (all but `VISIBILITY_MODELS`). The search has launches and the towns near them, but no summits and no small villages.
 */
export type GapId =
  /** Map layers after the last map hour, `mapEndHour` in models.json. Issue 1546. */
  | 'map-days'
  /** Activation times of airspace. The build drops them. */
  | 'airspace-hours'
  /** A map layer that neither the finest model nor one with cells up to twice as large has. Visibility can be from any model. */
  | 'layer'
  /** Mountain wave where no model with a grid of 3.5 km or finer has a vertical wind. HRDPS has none. */
  | 'wave'
  /** Convergence lines from grids wider than 12 km, such as GFS. */
  | 'meeting'
  /** Offline areas. `@av/packs` saves and serves them; v2 has no controls for them yet. */
  | 'areas'
  /** Forecasts older than the stored runs. */
  | 'archive';
