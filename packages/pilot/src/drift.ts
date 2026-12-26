/** A wing in wind. */

/** A slower wing makes no progress, m/s. */
export const SLOWEST = 1.4;
/** Speed over the ground in the direction (dx, dy), a unit vector, with the nose held into the crosswind, m/s. 0 without progress. */
export function speedOver(airspeed: number, u: number, v: number, dx: number, dy: number): number {
  const cross = u * dy - v * dx;
  const left = airspeed * airspeed - cross * cross;
  if (left <= 0) return 0;
  const over = Math.sqrt(left) + u * dx + v * dy;
  return over < SLOWEST ? 0 : over;
}
