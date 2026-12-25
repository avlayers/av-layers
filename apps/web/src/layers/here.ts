/** The place for the pictures of the layers: the open launch, else the launch nearest to the centre of the map, else the ground there. */
import { valueOf } from '@av/feed';
import type { Spot } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import { assess, assessHour, type Assessment } from '../core/assessment.ts';
import { feed } from '../core/feed.ts';
import { middle, S } from '../core/state.ts';
import { launchHour } from '../core/view.ts';
import { launchesInView } from '../map/launches.ts';

export interface Here {
  readonly spot: Spot;
  readonly assessment: Assessment;
}
export function here(): Here | null {
  const { site, map, t } = S;
  if (site) return { spot: site, assessment: assess(site, t) };
  const nearest = leastBy(launchesInView(), ({ spot }) => Math.hypot(spot.at[0] - map.x, spot.at[1] - map.y));
  if (nearest) {
    /* map data has only what the marks need, so the forecast of the place comes first */
    const whole = assess(nearest.spot, t);
    return whole.facts ? { spot: nearest.spot, assessment: whole } : nearest;
  }
  const spot = valueOf(feed().spot(middle()));
  return spot && { spot, assessment: assessHour(spot, launchHour(spot, t)) };
}
