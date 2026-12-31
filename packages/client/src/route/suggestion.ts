import { KPH_PER_MPS } from '@av/contracts/units';
import type { SuggestedXcRoute } from '@av/contracts/xc-route';
import { MIN_LEG_SPEED_MPS } from '@av/contracts/route-limits';
import { MAX_SPEED_KMH, MIN_SPEED_KMH, type Turnpoint } from './model.ts';

/** Restore the selected launch and turn the optimizer's leg speeds into a ground schedule. */
export function unpackSuggestedRoute(route: SuggestedXcRoute, o: Turnpoint) {
  const points: Turnpoint[] = route.turnpoints.map((tp, i, all) => {
    if (i === 0 || (route.closed && i === all.length - 1)) return tp.name ? { ...o, name: tp.name } : o;
    return { lat: tp.lat, lon: tp.lon, ...(tp.name ? { name: tp.name } : {}) };
  });
  return {
    points,
    taskSpeed: Math.max(MIN_SPEED_KMH, Math.min(MAX_SPEED_KMH, Math.round(route.averageSpeedKmh))),
    legSpeeds: route.legSpeedsKmh?.length === points.length - 1 ? route.legSpeedsKmh.map(v => Math.max(MIN_LEG_SPEED_MPS, v / KPH_PER_MPS)) : null,
    dwellS: Math.round(route.launchDwellSeconds ?? 0),
    startMs: Date.parse(route.startTime)
  };
}
