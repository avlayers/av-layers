/** Surface horizontal visibility warning band edges (m), kept separate from hashed publication method parameters. */
export const SURFACE_VISIBILITY_BANDS_M = /* @__PURE__ */ Object.freeze({
  /** Below this (1.5 km): severe visibility restriction (fog, heavy rain, or snow). */
  veryLow: 1_500,
  /** Below this (5 km): reduced / marginal visibility. */
  reduced: 5_000
} as const);
