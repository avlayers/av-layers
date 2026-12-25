/** The place the scenes speak for: the open launch, else the launch nearest the middle of the map, else the ground there. */
import { valueOf } from '@av/feed';
import type { Spot } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import { S } from '../core/state.ts';
import { feed, judge, launchHour, look, middle, type Look } from '../core/world.ts';
import { launchesInView } from '../map/launches.ts';

export interface Here {
  readonly spot: Spot;
  readonly look: Look;
}
export function here(): Here | null {
  const { site, map, t } = S;
  if (site) return { spot: site, look: look(site, t) };
  const nearest = leastBy(launchesInView(), ({ spot }) => Math.hypot(spot.at[0] - map.x, spot.at[1] - map.y));
  if (nearest) {
    /* the maps carry only what the marks need; the whole forecast of the place knows the rest */
    const whole = look(nearest.spot, t);
    return whole.facts ? { spot: nearest.spot, look: whole } : nearest;
  }
  const spot = valueOf(feed().spot(middle()));
  return spot && { spot, look: judge(spot, launchHour(spot, t)) };
}
