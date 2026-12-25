/** What the 3D view shows: the open launch, glide or route, or else the launches on the map. */
import { valueOf } from '@av/feed';
import type { Pos, Spot } from '@av/pilot';
import { landingAt } from '../core/forecast.ts';
import { lazy, loaded } from '../core/lazy.ts';
import { S } from '../core/state.ts';

/** A place on a flight path: its position, its height and the ground there, m above the sea. */
export interface FlightPoint {
  readonly at: Pos;
  readonly z: number;
  readonly ground: number;
}
export interface OpenView {
  readonly kind: 'launch' | 'glide' | 'route' | 'map';
  /** The open launch. A glide can start from it. */
  readonly spot: Spot | null;
  /** The turnpoints, or the start of the glide and its goal. */
  readonly points: readonly Pos[];
  /** The flight path. */
  readonly path: readonly FlightPoint[];
  /** Duration of the flight, h. 0 for a glide, which is over within the hour. */
  readonly hours: number;
  /** The landing of the launch, or the goal of the glide. */
  readonly landing: Pos | null;
}

const glideParts = lazy(async () => {
  const [{ glideGoal, glideNow }, { glideStart }, { reachPicture }] = await Promise.all([
    import('../glide/model.ts'),
    import('../glide/start.ts'),
    import('../glide/reach/index.ts')
  ]);
  return { glideGoal, glideNow, glideStart, reachPicture };
});
const routeParts = lazy(async () => {
  const [{ landsAt, routeNow }, { meanHeight }] = await Promise.all([
    import('../route/flight.ts'),
    import('../route/way.ts')
  ]);
  return { landsAt, meanHeight, routeNow };
});
const nothing = (): void => {};
/** The parts of the open glide; null without one, and while its code is loading. */
const glide = () => (S.pane === 'glide' ? loaded(glideParts, nothing) : null);

const NO_FLIGHT = { points: [], path: [], hours: 0, landing: null } as const;
type Flight = Omit<OpenView, 'kind' | 'spot'>;
/** The path ends where it is this far below the ground of the picture, m. The two have different resolutions. */
const GRAZES = 20;
function glideFlight(): Flight {
  const parts = glide();
  const start = parts?.glideStart();
  if (!parts || !start) return NO_FLIGHT;
  const landing = parts.glideGoal();
  const { steps = [], contact = null } = parts.glideNow()?.line ?? {};
  const path = steps.filter(({ z, ground, metres }) => z > ground - GRAZES && (!contact || metres <= contact.metres));
  return { points: landing ? [start.at, landing] : [start.at], path, hours: 0, landing };
}
function routeFlight(): Flight {
  const { points } = S.route;
  const parts = loaded(routeParts, nothing);
  const flown = parts?.routeNow();
  if (!parts || !flown) return { ...NO_FLIGHT, points };
  const path = flown.stretches.flatMap(stretch => {
    const { middle, ground } = stretch;
    return ground === null ? [] : [{ at: middle, z: parts.meanHeight(stretch), ground }];
  });
  return { points, path, hours: parts.landsAt(flown) - S.t, landing: null };
}
export const landingOf = (spot: Spot): Pos | null => valueOf(landingAt(spot))?.at ?? null;
export function openView(): OpenView {
  const { pane, site } = S;
  if (pane === 'glide') return { kind: 'glide', spot: site, ...glideFlight() };
  if (pane === 'route') return { kind: 'route', spot: null, ...routeFlight() };
  if (pane === 'launch' && site) return { ...NO_FLIGHT, kind: 'launch', spot: site, landing: landingOf(site) };
  return { ...NO_FLIGHT, kind: 'map', spot: null };
}
/** The reach of the open glide, drawn on the ground. */
export const reachOver = () => glide()?.reachPicture() ?? null;
