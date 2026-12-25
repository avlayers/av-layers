/** The subject of the 3D view and its first camera position. */
import type { Subject } from '@av/map/relief';
import { bearing, boxOf, distance, metresPerUnit } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { frame } from '../core/size.ts';
import { S } from '../core/state.ts';
import { glideEnds } from './plans.ts';

type Aim = Omit<Subject, 'id'>;
/** Distance of the camera: for a route, and least and greatest for a glide and for the map, km. */
const ROUTE_KM = 25;
const GLIDE_KM = { least: 7.5, most: 20 };
const MAP_KM = { least: 8, most: 24 };
/** Share of the width of the map that fills the picture. */
const SHARE = 0.9;
const middle = (a: number, b: number): number => mix(a, b, 0.5);

function overRoute(): Aim {
  const [west, north, east, south] = boxOf(S.route.points);
  return { at: [middle(west, east), middle(north, south)], far: ROUTE_KM, along: null, pitch: 0.55 };
}
function besideGlide({ start, goal }: NonNullable<ReturnType<typeof glideEnds>>): Aim {
  const end = goal ?? start;
  return {
    at: [middle(start[0], end[0]), middle(start[1], end[1])],
    far: clamp((distance(start, end) / 1000) * 2.5, GLIDE_KM.least, GLIDE_KM.most),
    along: bearing(start, end) + 62,
    pitch: 0.5
  };
}
function aimNow(): Aim {
  const { pane, site, route, map } = S;
  if (pane === 'route' && route.points.length > 1) return overRoute();
  const glide = glideEnds();
  if (glide) return besideGlide(glide);
  /* a launch from in front of its slope */
  if (pane === 'launch' && site)
    return { at: site.at, far: 9.5, along: site.faces === null ? 0 : site.faces + 152, pitch: 0.42, up: 0.35 };
  const wide = ((frame.w / map.k) * metresPerUnit(map.y) * SHARE) / 1000;
  return { at: [map.x, map.y], far: clamp(wide, MAP_KM.least, MAP_KM.most), along: null, pitch: 0.55 };
}
function idNow(): string {
  const { pane, site, route } = S;
  if (pane === 'route') return `route|${route.points.length}`;
  if (pane === 'glide') return `glide|${site?.id ?? ''}|${glideEnds() ? 'known' : ''}`;
  return pane === 'launch' ? `launch|${site?.id ?? ''}` : 'map';
}
export const subjectNow = (): Subject => ({ id: idNow(), ...aimNow() });
