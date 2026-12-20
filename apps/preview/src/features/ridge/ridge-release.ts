/**
 * The ridge response build the app draws (`/v1/terrain/ridge/<build>`, ADR 0009), or '' where none is pinned: Ridge
 * then stays out of the dock and Layers. A new build is pinned here once its manifest is published, so a deploy never points at
 * tiles still being written.
 */
export const RIDGE_BUILD: string = 'ridge-v2-fa356a37-20261219T0000Z';
/** Ridge paints map tiles z9–11 and shows from half a zoom below. */
export const RIDGE_MIN_ZOOM = 9, RIDGE_MAX_ZOOM = 11;
export const RIDGE_VISIBLE_ZOOM = RIDGE_MIN_ZOOM - 0.5;
