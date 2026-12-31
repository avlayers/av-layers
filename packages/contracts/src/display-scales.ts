/** International mile (NIST SP 811, Appendix B.8). */
export const METRES_PER_MILE = 1609.344;
export const MPH_PER_MPS = 3600 / METRES_PER_MILE;
/** Keep the display precision used at rounding boundaries. Wind barbs use KNOTS_PER_MPS. */
export const DISPLAY_KNOTS_PER_MPS = 1.9438444924;
export const MM_PER_INCH = 25.4;
export const FAHRENHEIT_PER_CELSIUS = 1.8, FREEZING_F = 32;

/** Net-climb band boundaries (m/s). Sky has its own lower limit for showing marginal lift. */
export const MARGINAL_CLIMB_MPS = 0.35;
export const CLIMB_THRESHOLDS = { light: 0.75, moderate: 1.5, good: 2.5, strong: 3.5, booming: 4.5 } as const;
