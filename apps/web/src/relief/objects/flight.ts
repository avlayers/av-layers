/** The flight path, with an area down to the ground that shows its height. */
import { line, quad, type Corners, type FrameContext } from '@av/map/relief';
import { objects3d } from '@av/tokens';
import type { FlightPoint } from '../open.ts';
import { inked, type SceneObjects } from './shared.ts';

const { flight: look } = objects3d;
const INK = { halo: inked(look.halo), line: inked(look.line), area: inked(look.area) };

export function flight({ flat }: SceneObjects, context: FrameContext, path: readonly FlightPoint[]): void {
  const { world } = context;
  const points = path.map(({ at, z, ground }) => ({
    air: world.toPoint(...at, z),
    foot: world.toPoint(...at, ground)
  }));
  /* the lines are drawn over the whole area, and the halo below the whole line */
  const halos: Corners = [];
  const lines: Corners = [];
  points.slice(1).forEach((to, i) => {
    const from = points[i]!;
    quad(flat, [from.foot, to.foot, from.air, to.air], INK.area);
    line(halos, from.air, to.air, INK.halo, context);
    line(lines, from.air, to.air, INK.line, context);
  });
  for (const value of [...halos, ...lines]) flat.push(value);
}
