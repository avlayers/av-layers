/** The place for the pictures of the layers: the open launch, else the launch nearest to the centre of the map, else the ground there. */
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
    /* map data has only what the marks need, so the forecast of the place comes first */
    const whole = look(nearest.spot, t);
    return whole.facts ? { spot: nearest.spot, look: whole } : nearest;
  }
  const spot = valueOf(feed().spot(middle()));
  return spot && { spot, look: judge(spot, launchHour(spot, t)) };
}
