export * as WEATHER_DISPLAY from './weather-display.js';

/** Height above the model's ground of the wind aloft stored in a launch file, m. */
export const LAUNCH_FILE_WIND_AGL_M = 750;
/** Storm levels in the precipitation field and launch forecasts. */
export const PRECIP_DRY_LIGHTNING = 1, PRECIP_STORM = 2, PRECIP_LIGHTNING = 3;

/** Warm nose above cold air (#144, #1536). Sky limits the floor height, Windgram also checks moisture. */
export const MELTING_LAYER = { coldC: -0.5, warmC: 0.5, reachM: 3500, moistRhPercent: 80 } as const;

/** How far a moist layer may miss the parcel base and still supply the cumulus top (#143, #1542). */
export const CU_ABOVE_BASE_M = 180, CU_BELOW_BASE_M = 80;

/** Wind from outside a launch sector and over its crest (#226, #1542). */
export const TAILWIND_KMH = 10, LEE_WIND_KMH = 20;
export const OCTANTS = 8, OCTANT_DEG = 360 / OCTANTS;
/** Nearest wind sector clockwise from north. */
export const octant = (degrees: number): number => Math.round((((degrees % 360) + 360) % 360) / OCTANT_DEG) % OCTANTS;
