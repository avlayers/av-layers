/** The line you fly, with a curtain down to the ground, so its height can be seen. */
import { band, quad, WHITE, type Corners, type Kit } from '@av/map/relief';
import { PLAN, type Things } from './shared.ts';

/** A place on the line: its position, its height, and the ground under it, m. */
export interface FlightPoint {
  readonly at: readonly [x: number, y: number];
  readonly z: number;
  readonly ground: number;
}
export function flight({ flat }: Things, { world, axes, zoom }: Kit, path: readonly FlightPoint[]): void {
  const thick = zoom * 0.0045;
  const points = path.map(({ at, z, ground }) => ({ air: world.at(...at, z), foot: world.at(...at, ground) }));
  /* the line lies over its curtain, and its rim under all of it */
  const rim: Corners = [];
  const line: Corners = [];
  points.slice(1).forEach((to, i) => {
    const from = points[i]!;
    quad(flat, from.foot, to.foot, from.air, to.air, PLAN, 0.2);
    band(rim, from.air, to.air, thick * 1.9, WHITE, 0.95, axes.z);
    band(line, from.air, to.air, thick, PLAN, 1, axes.z);
  });
  for (const value of [...rim, ...line]) flat.push(value);
}
