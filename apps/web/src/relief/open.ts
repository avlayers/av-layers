/** What the 3D view shows: the open launch, glide or route, or else the launches on the map. */
import type { Vec3 } from '@av/map/relief';
import { bearing, flownSteps, meanHeight, type Flight, type Pos, type Spot, type Verdict } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { lazy, loaded } from '../core/lazy.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';

/** A place on a flight path: its position, its height and the ground there, m above the sea, and its distance from the start, m. */
export interface FlightPoint {
  readonly at: Pos;
  readonly z: number;
  readonly ground: number;
  readonly metres: number;
  /** Of the line that ends here. */
  readonly verdict: Verdict;
}
export interface OpenView {
  readonly kind: 'launch' | 'glide' | 'route' | 'map';
  /** The open launch. A glide can start from it. */
  readonly spot: Spot | null;
  /** The turnpoints, or the start of the glide and its goal. */
  readonly points: readonly Pos[];
  /** The flight path. */
  readonly path: readonly FlightPoint[];
  /** The place on the path that the wing was moved to, and its direction there, degrees. */
  readonly wing: { readonly at: Vec3; readonly course: number } | null;
}
/** Whether the wing flies along the path. */
export const isInFlight = ({ wing }: OpenView): boolean => S.play && wing !== null;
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
function placeAt(path: readonly FlightPoint[], metres: number): Vec3 {
  const next = path.findIndex((point, i) => i > 0 && point.metres >= metres);
  const [from, to] = [path.at(next < 0 ? -2 : next - 1)!, path.at(next)!];
  const share = clamp((metres - from.metres) / (to.metres - from.metres || 1));
  return [mix(from.at[0], to.at[0], share), mix(from.at[1], to.at[1], share), mix(from.z, to.z, share)];
}
/** The direction is measured over this distance behind the wing and ahead of it, m. */
const BEHIND_M = 250;
const AHEAD_M = 700;
function wingAt(path: readonly FlightPoint[], metres: number | null): OpenView['wing'] {
  if (metres === null || path.length < 2) return null;
  const [west, north] = placeAt(path, metres - BEHIND_M);
  const [east, south] = placeAt(path, metres + AHEAD_M);
  return { at: placeAt(path, metres), course: bearing([west, north], [east, south]) };
}
function glideLine(): Line {
  const parts = glide();
  const start = parts?.glideStart();
  if (!parts || !start) return NO_FLIGHT;
  const { goal, line } = parts.glideNow() ?? {};
  const steps = line ? flownSteps(line, GRAZES) : [];
  const path = steps.map(({ at, z, ground, metres }) => ({ at, z, ground, metres, verdict: 'ok' }) as const);
  return { points: goal ? [start.at, goal] : [start.at], path, wing: wingAt(path, S.glide.along) };
}
/** From the launch through the middle of every stretch to the landing. Stretches without a height are left out. */
function pathOf({ stretches, ends, metres: length }: Flight): readonly FlightPoint[] {
  const [first, last] = [stretches[0]!, stretches.at(-1)!];
  const onGround = (at: Pos, ground: number | null, metres: number, verdict: Verdict): readonly FlightPoint[] =>
    ground === null ? [] : [{ at, z: ground, ground, metres, verdict }];
  return [
    ...onGround(first.from, ends[0], 0, first.verdict),
    ...stretches.flatMap(({ middle: at, ground, heights, metres, length: own, verdict }): readonly FlightPoint[] =>
      ground === null || !heights ? [] : [{ at, z: meanHeight(heights), ground, metres: metres + own / 2, verdict }]
    ),
    ...onGround(last.to, ends[1], length, last.verdict)
  ];
}
function routeLine(): Line {
  const { points } = S.route;
  const parts = loaded(routeParts, nothing);
  const flown = parts?.routeNow();
  const path = flown ? pathOf(flown) : [];
  return { points, path, wing: wingAt(path, parts?.metresNow() ?? null) };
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
