/** What the 3D view shows: the open launch, glide or route, or else the launches on the map. */
import type { Vec3 } from '@av/map/relief';
import { flownSteps, meanHeight, type Flight, type Pos, type Spot } from '@av/pilot';
import { mix } from '@av/sky/math';
import { lazy, loaded } from '../core/lazy.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';

/** A place on a flight path: its position, its height and the ground there, m above the sea, and the time there, h. */
export interface FlightPoint {
  readonly at: Pos;
  readonly z: number;
  readonly ground: number;
  readonly t: number;
}
export interface OpenView {
  readonly kind: 'launch' | 'glide' | 'route' | 'map';
  /** The open launch. A glide can start from it. */
  readonly spot: Spot | null;
  /** The turnpoints, or the start of the glide and its goal. */
  readonly points: readonly Pos[];
  /** The flight path. */
  readonly path: readonly FlightPoint[];
  /** The place on the path that the wing was moved to. */
  readonly wing: Vec3 | null;
}
/** Whether the launches of the map are marked. On a phone an open launch has the picture for itself. */
export const showsLaunches = ({ kind }: OpenView): boolean =>
  S.map.launches && (kind === 'map' || (kind === 'launch' && isWide()));

/** The pane with the subject: the open one, or the one that it was opened from, such as a launch below the layers. */
function paneBelow(): 'launch' | 'glide' | 'route' | null {
  const panes = [...S.paneHistory.map(({ pane }) => pane), S.pane];
  const subject = panes.findLast(pane => pane === 'launch' || pane === 'glide' || pane === 'route');
  /* the wide layout shows a launch without a pane */
  return subject ?? (isWide() && S.site ? 'launch' : null);
}

const glideParts = lazy(async () => {
  const [{ glideNow }, { glideStart }, { reachPicture }] = await Promise.all([
    import('../glide/model.ts'),
    import('../glide/start.ts'),
    import('../glide/reach/index.ts')
  ]);
  return { glideNow, glideStart, reachPicture };
});
const routeParts = lazy(() => import('../route/flight.ts'));
const nothing = (): void => {};
/** The parts of the open glide; null without one, and while its code is loading. */
const glide = () => (paneBelow() === 'glide' ? loaded(glideParts, nothing) : null);

const NO_FLIGHT = { points: [], path: [], wing: null } as const;
type Line = Pick<OpenView, 'points' | 'path' | 'wing'>;
/** The path ends where it is this far below the ground of the 3D view, m. */
const GRAZES = 20;
/** A glide is over within the hour. */
function glideLine(): Line {
  const parts = glide();
  const start = parts?.glideStart();
  if (!parts || !start) return NO_FLIGHT;
  const { goal, line } = parts.glideNow() ?? {};
  const path = line ? flownSteps(line, GRAZES).map(({ at, z, ground }) => ({ at, z, ground, t: S.t })) : [];
  return { points: goal ? [start.at, goal] : [start.at], path, wing: null };
}
const HOUR_S = 3600;
/** From the launch through the middle of every stretch to the landing. Stretches without a height are left out. */
function pathOf({ stretches, times, ends }: Flight): readonly FlightPoint[] {
  const [first, last] = [stretches[0]!, stretches.at(-1)!];
  const onGround = (at: Pos, ground: number | null, t: number): readonly FlightPoint[] =>
    ground === null ? [] : [{ at, z: ground, ground, t }];
  return [
    ...onGround(first.from, ends[0], times[0]!),
    ...stretches.flatMap(({ middle: at, ground, heights, t, length, speed }): readonly FlightPoint[] =>
      ground === null || !heights ? [] : [{ at, z: meanHeight(heights), ground, t: t + length / speed / 2 / HOUR_S }]
    ),
    ...onGround(last.to, ends[1], times.at(-1)!)
  ];
}
/** The place on the path at a time. */
function placeAt(path: readonly FlightPoint[], t: number): Vec3 | null {
  const next = path.findIndex(point => point.t >= t);
  const [from, to] = [path[next - 1], path[next]];
  if (!to) return null;
  const share = from ? (t - from.t) / (to.t - from.t) : 1;
  const { at, z } = from ?? to;
  return [mix(at[0], to.at[0], share), mix(at[1], to.at[1], share), mix(z, to.z, share)];
}
function routeLine(): Line {
  const { points } = S.route;
  const parts = loaded(routeParts, nothing);
  const flown = parts?.routeNow();
  const path = flown ? pathOf(flown) : [];
  const moved = parts?.wingNow();
  return { points, path, wing: moved ? placeAt(path, moved.t) : null };
}
export function openView(): OpenView {
  const pane = paneBelow();
  const { site } = S;
  if (pane === 'glide') return { kind: 'glide', spot: site, ...glideLine() };
  if (pane === 'route') return { kind: 'route', spot: null, ...routeLine() };
  if (pane === 'launch' && site) return { ...NO_FLIGHT, kind: 'launch', spot: site };
  return { ...NO_FLIGHT, kind: 'map', spot: null };
}
/** The reach of the open glide, drawn on the ground. */
export const reachOver = () => glide()?.reachPicture() ?? null;
