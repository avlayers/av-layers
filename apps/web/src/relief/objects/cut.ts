/** The line of the side view through the airspace, on the ground. */
import { line, type Corners, type FrameContext, type Vec3 } from '@av/map/relief';
import { step } from '@av/pilot';
import { mix } from '@av/sky/math';
import { objects3d } from '@av/tokens';
import { S } from '../../core/state.ts';
import { HALF } from '../../zone/cut.ts';
import { inked, type SceneObjects } from './shared.ts';

const { halo, line: thin } = objects3d.cut;
const [HALO, LINE] = [inked(halo), inked(thin)];
const PIECES = 80;
/** Height over the ground, so slopes do not hide it, m. */
const OVER = 25;
export function cutLine({ flat }: SceneObjects, context: FrameContext): void {
  if (!S.zone) return;
  const { world } = context;
  const { at, azimuth } = S.zone;
  const points = Array.from({ length: PIECES + 1 }, (_, i): Vec3 => {
    const place = step(at, azimuth, mix(-HALF, HALF, i / PIECES));
    return world.toPoint(...place, world.land(...place) + OVER);
  });
  const [halos, lines]: readonly [Corners, Corners] = [[], []];
  points.slice(1).forEach((to, i) => {
    line(halos, points[i]!, to, HALO, context);
    line(lines, points[i]!, to, LINE, context);
  });
  for (const value of [...halos, ...lines]) flat.push(value);
}
