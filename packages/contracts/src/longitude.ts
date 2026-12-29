/** `lon` moved by whole turns to within 180° of `near`: the world copy under the camera, or a short leg across ±180°. `lonNear(lon, 0)` wraps it. */
export const lonNear = (lon: number, near: number): number => lon - 360 * Math.round((lon - near) / 360);
