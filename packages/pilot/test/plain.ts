/** Glides from 1,600 m over a plain at 600 m to a goal 4.2 km in the east. */
import type { Pos } from '../src/geo.ts';
import { glideMap, type GlideMap, type GlideStart } from '../src/glide/map.ts';
import type { AreaWind } from '../src/glide/wind.ts';
import { DEFAULT_WING } from '../src/limits.ts';
import type { Relief } from '../src/relief.ts';
import { KREUZJOCH } from './zones.ts';

export const [X, Y] = KREUZJOCH;
export const PLAIN: Relief = { at: () => 600 };
/** The same wind everywhere, m/s. */
export const blowing = (east: number, north = 0): AreaWind => ({ at: () => [east, north] });
/** Calm air, with a goal 50 m above the ground. */
export const mapFrom = (alt: number, relief: Relief = PLAIN, change: Partial<GlideStart> = {}): GlideMap =>
  glideMap({
    ...{ relief, at: KREUZJOCH, alt, wing: DEFAULT_WING, wind: null, goalHeight: 50, isRough: false },
    ...change
  })!;
/** World units east of the start. */
export const eastOf = (units: number): Pos => [X + units, Y];
export const GOAL = eastOf(60);
