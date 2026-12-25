/** Rain: fine lines from the cloud to the ground, leaning with the wind. */
import { band, type Color, type Kit } from '@av/map/relief';
import { windOver } from '@av/pilot';
import { KMH, vector } from '@av/sky/math';
import type { Weather } from '../weather/index.ts';
import { showers } from '../weather/showers.ts';
import type { Things } from './shared.ts';

const RAIN: Color = [0.2, 0.38, 0.58];
/** The wind that leans it is read this high over the ground, m. */
const LEANS_AT = 800;
/** Units the top stands upwind for each kilometre of height and each m/s. */
const LEAN = 0.07 * KMH;
export function rain({ flat }: Things, { world, axes, zoom }: Kit, weather: Weather): void {
  const { hour } = weather;
  const wind = hour && windOver(hour, (hour.ground ?? 0) + LEANS_AT);
  const [east, north] = wind ? vector(wind) : [0, 0];
  for (const { at, ground, top } of showers(world, weather)) {
    const lean = ((top - ground) / 1000) * LEAN;
    const cloud = world.at(at[0] - east * lean, at[1] + north * lean, top);
    band(flat, world.at(...at, ground), cloud, zoom * 0.0011, RAIN, 0.34, axes.z);
  }
}
