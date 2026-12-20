/**
 * Canonical touch/pointer thresholds for the shell interaction plane (#1021).
 * Exported as flat named constants so Rollup/Terser tree-shakes unused tokens out of first-forecast.
 */
/** Universal dead-zone before a press commits to a drag or axis lock (CSS px). */
export const SLOP_PX = 8;
/** Clock tape tap vs scrub slop (tighter horizontal feel preserved). */
export const TAPE_TAP_PX = 5;
/** Clock week-bar tap vs scrub slop (forgiving under a rolling thumb). */
export const WEEK_TAP_PX = 10;
/** Thumb-strip sideways travel before a tap turns into a slide-pick. */
export const STRIP_SLIDE_PX = 16;
/** Segment-edge hysteresis so a shaky thumb never flickers between picks. */
export const STRIP_HYSTERESIS_PX = 8;
/** Vertical drift outside a thumb strip before it dims to "no change". */
export const STRIP_CANCEL_PX = 48;
/** Post-lift linger showing what was picked (matches thumb-switch.css). */
export const STRIP_LINGER_MS = 450;
/** Duration to drop synthetic browser clicks routed through dismiss-stack.ts. */
export const GHOST_CLICK_MS = 400;
/** Vertical flick velocity (px/ms) that steps one non-closing sheet detent. */
export const FLICK_VELOCITY = 0.35;
/** Pointer pause (ms) after which velocity decays to 0 (matches clock.ts). */
export const VELOCITY_STALE_MS = 90;
/** EMA smoothing factor for pointer velocity (matches clock.ts). */
export const VELOCITY_ALPHA = 0.4;
/** Rubber-band resistance multiplier past highest/lowest detents. */
export const RUBBER_BAND = 0.3;
/** Raw downward travel (px) from Place glance required to close the place. */
export const PLACE_CLOSE_PX = 84;
/** Raw downward travel (px) to dismiss a bottom-anchored modal sheet. */
export const MODAL_CLOSE_PX = 72;
/** Far drag travel (px) that steps 2 detents on the 3-height Route sheet. */
export const SHEET_FAR_PX = 160;
/** Upward cancel distance on Clock tape before horizontal scrub commits. */
export const CLOCK_CANCEL_UP_PX = 24;
/** Desktop hover intent delay (ms) before opening a quick-glance pop-up. */
export const HOVER_PEEK_MS = 180;
/** Long-press delay (ms) for standalone icon label hints. */
export const LONG_PRESS_MS = 400;
/** Sheet settle animation duration (0 ms under prefers-reduced-motion). */
export const SETTLE_MS = 220;
