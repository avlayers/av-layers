/** Conversion factors shared by the file encodings and the displays. */
export const METRES_PER_FOOT = 0.3048;
export const FEET_PER_MINUTE_TO_MPS = METRES_PER_FOOT / 60;
export const KPH_PER_MPS = 3.6;
export const KNOTS_PER_MPS = 3600 / 1852;

/** Star ratings are stored at 0.05 resolution (#202). */
export const STORED_STEPS_PER_STAR = 20;
