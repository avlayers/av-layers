import { latLon } from '@av/pilot';
import { provideBars, S, stableOrigin } from '@av/state';
import { routeBarNow, routeBars, selectedPlace } from '@av/state/route';
import { inViewRoute } from './commands.ts';

provideBars('route', {
  bars: routeBars,
  name: () => 'Start',
  place: () => latLon(stableOrigin(S.route.points)!),
  now: routeBarNow,
  passing: () => selectedPlace()?.t ?? null,
  has: () => S.route.points.length > 1 && !(S.page === 'xc' && !inViewRoute())
});
