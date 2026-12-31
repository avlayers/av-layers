/** MapLibre's Earth radius (`LngLat.distanceTo`), the one radius every route and map distance uses. */
export const EARTH_RADIUS_M = 6_371_008.8;
/** Web Mercator world width at the equator, rounded to the millimetre. */
export const MERCATOR_WORLD_M = 40_075_016.686;
/** Approximate equatorial arc used to choose grid strides and compare nearby fixes. */
export const EQUATOR_M_PER_DEGREE = 111_320;

/** `lon` moved by whole turns to within 180° of `near`: the world copy under the camera, or a short leg across ±180°. `lonNear(lon, 0)` wraps it. */
export const lonNear = (lon: number, near: number): number => lon - 360 * Math.round((lon - near) / 360);
