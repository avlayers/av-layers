/** The subject of the 3D view and its first camera position. */
import type { Subject } from '@av/map/relief';
import { bearing, boxOf, distance, metresPerUnit, type Pos, type Spot } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { frame } from '../core/size.ts';
import { S } from '../core/state.ts';
import { openView, type OpenView } from './open.ts';

type Aim = Omit<Subject, 'id'>;
/** Least distance of the camera from a route, and least and greatest from a glide and from the map, km. */
const ROUTE_KM = 8;
const GLIDE_KM = { min: 7.5, max: 20 };
const MAP_KM = { min: 8, max: 24 };
/** Share of the width of the map that fills the picture. */
const SHARE = 0.9;
/** Of the camera over a route and over the map, radians. */
const PITCH = 0.55;
function middleOf(points: readonly Pos[]): Pos {
  const [west, north, east, south] = boxOf(points);
  return [mix(west, east, 0.5), mix(north, south, 0.5)];
}

const overRoute = (points: readonly Pos[]): Aim => ({
  at: middleOf(points),
  far: ROUTE_KM,
  along: null,
  pitch: PITCH,
  places: points
});
function besideGlide(points: readonly Pos[]): Aim {
  const [start, end] = [points[0]!, points.at(-1)!];
  return {
    at: middleOf(points),
    far: clamp((distance(start, end) / 1000) * 2.5, GLIDE_KM.min, GLIDE_KM.max),
    along: bearing(start, end) + 62,
    pitch: 0.5
  };
}
/** In front of the slope. */
const beforeLaunch = ({ at, faces }: Spot): Aim => ({
  at,
  far: 9.5,
  along: faces === null ? 0 : faces + 152,
  pitch: 0.42,
  up: 0.35
});
function overMap(at: Pos): Aim {
  const wide = ((frame.w / S.map.k) * metresPerUnit(at[1]) * SHARE) / 1000;
  return { at, far: clamp(wide, MAP_KM.min, MAP_KM.max), along: null, pitch: PITCH };
}
function aimAt({ kind, spot, points }: OpenView): Aim {
  if (kind === 'route' && points.length > 1) return overRoute(points);
  if (kind === 'glide' && points.length) return besideGlide(points);
  return kind === 'launch' && spot ? beforeLaunch(spot) : overMap([S.map.x, S.map.y]);
}
/** A route with another turnpoint is a new subject, a glide to another goal is not. */
const idOf = ({ kind, spot, points }: OpenView): string =>
  [kind, spot?.id ?? '', kind === 'glide' ? points.length > 0 : points.join(';')].join('|');
/** The last subject, and the last one without a pane, to which the camera returns when the panes close. It stays if there was none. */
let last: Subject | null = null;
let alone: Subject | null = null;
/** Without an open pane the next view starts over the map. */
export const startOverMap = (): void => {
  last = null;
  alone = null;
};
export function subjectNow(): Subject {
  const { looksAt } = S;
  const open = openView();
  const opened = (): Subject => ({ id: idOf(open), ...aimAt(open) });
  if (looksAt) alone = { id: looksAt.join(), ...overMap(looksAt) };
  else if (open.kind === 'map') alone ??= last ?? opened();
  last = looksAt || open.kind === 'map' ? alone! : opened();
  return last;
}
