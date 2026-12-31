/** Model wind anchors above the model terrain, shared by the column encoder and readers. */
export const SURFACE_WIND_AGL_M = 10, UPPER_WIND_AGL_M = 100;

/** Straight-flight sink. */
export const SINK_MPS = 1;
/** Reference height AGL for Ridge upslope wind and speed limits. */
export const RIDGE_WIND_AGL_M = 50;

/** Windgram shear mark from #143, shared with launch and point views in #969. */
export const SHEARED_LIFT = /* @__PURE__ */ Object.freeze({
  minimumClimbMps: 0.2,
  maximumBuoyancyShearRatio: 0.35,
  maximumRainMmPerHour: 0.04
} as const);

/** Star-rating hazards and parcel adjustment also read by the point and route forecasts. */
export const GALE_KMH = 45, MOUNTAIN_GALE_REDUCTION_KMH = 9, CLEAR_GALE_KMH = 45;
export const GUST_HAZARD_KMH = 50, EXTREME_ALOFT_KMH = 60;
export const MIXED_LAYER_CAPE_FACTOR = 1.5;
export const RAIN_HAZARD_MM_H = 1;
export const STORM_DILATION_RADIUS_M = 15_000, STORM_RING_RADIUS_M = 30_000;
export const PARAMETERISED_CAPE_JKG = 400, RESOLVING_CAPE_JKG = 600;
