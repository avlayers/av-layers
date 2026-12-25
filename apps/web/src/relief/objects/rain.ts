/** Rain as thin lines from the cloud to the ground, slanted by the wind. */
import { line, type FrameContext } from '@av/map/relief';
import { windOver } from '@av/pilot';
import { KMH, vector } from '@av/sky/math';
import { objects3d } from '@av/tokens';
import type { Weather } from '../weather/index.ts';
import { showers } from '../weather/showers.ts';
import { inked, type SceneObjects } from './shared.ts';

const RAIN = inked(objects3d.rain);
/** Height above the ground of the wind that slants the rain, m. */
const LEANS_AT = 800;
/** Offset of the upper end, world units for each km of height and each m/s. */
const LEAN = 0.07 * KMH;
export function rain({ flat }: SceneObjects, context: FrameContext, weather: Weather): void {
  const { world } = context;
  const { hour } = weather;
  const wind = hour && windOver(hour, (hour.ground ?? 0) + LEANS_AT);
  const [east, north] = wind ? vector(wind) : [0, 0];
  for (const { at, ground, top } of showers(world, weather)) {
    const lean = ((top - ground) / 1000) * LEAN;
    const cloud = world.toPoint(at[0] - east * lean, at[1] + north * lean, top);
    line(flat, world.toPoint(...at, ground), cloud, RAIN, context);
  }
}
