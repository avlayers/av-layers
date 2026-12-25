/** The flight path, with an area down to the ground that shows its height. */
import { band, quad, type Corners, type FrameContext } from '@av/map/relief';
import { objects3d } from '@av/tokens';
import { HALO, shade, type SceneObjects } from './shared.ts';

const FLIGHT = shade(objects3d.flight);

/** A place on the path: its position, its height and the ground there, m above the sea. */
export interface FlightPoint {
  readonly at: readonly [x: number, y: number];
  readonly z: number;
  readonly ground: number;
}
export function flight(
  { flat }: SceneObjects,
  { world, axes, zoom }: FrameContext,
  path: readonly FlightPoint[]
): void {
  const thick = zoom * 0.0045;
  const points = path.map(({ at, z, ground }) => ({
    air: world.toPoint(...at, z),
    foot: world.toPoint(...at, ground)
  }));
  /* the line is drawn over the area, and its halo below the whole line */
  const halo: Corners = [];
  const line: Corners = [];
  points.slice(1).forEach((to, i) => {
    const from = points[i]!;
    quad(flat, from.foot, to.foot, from.air, to.air, FLIGHT, 0.2);
    band(halo, from.air, to.air, thick * 1.9, HALO, 0.95, axes.z);
    band(line, from.air, to.air, thick, FLIGHT, 1, axes.z);
  });
  for (const value of [...halo, ...line]) flat.push(value);
}
