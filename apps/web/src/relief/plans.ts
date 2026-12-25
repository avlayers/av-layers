/** The open glide or route for the 3D view. */
import { valueOf } from '@av/feed';
import type { Pos, Spot } from '@av/pilot';
import { landingAt } from '../core/forecast.ts';
import { lazy, loaded } from '../core/lazy.ts';
import { openPlace, S } from '../core/state.ts';
import type { FlightPoint } from './objects/index.ts';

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
/** Null without an open glide, and while its code is loading. */
const glide = () => (S.pane === 'glide' ? loaded(glideParts, nothing) : null);
const route = () => (S.pane === 'route' ? loaded(routeParts, nothing) : null);

/** The path ends where it is this far below the ground of the picture, m. The two have different resolutions. */
const GRAZES = 20;
function glideLine(): readonly FlightPoint[] {
  const line = glide()?.glideNow()?.line;
  if (!line) return [];
  const { steps, contact } = line;
  return steps.filter(({ z, ground, metres }) => z > ground - GRAZES && (!contact || metres <= contact.metres));
}
function routeLine(): readonly FlightPoint[] {
  const parts = route();
  const stretches = parts?.routeNow()?.stretches ?? [];
  return stretches.flatMap(stretch => {
    const { middle, ground } = stretch;
    return ground === null ? [] : [{ at: middle, z: parts!.meanHeight(stretch), ground }];
  });
}
/** The path of the open glide or route; empty without one. */
export const flightLine = (): readonly FlightPoint[] => (S.pane === 'glide' ? glideLine() : routeLine());
/** Duration of the open route, h; 0 without one. */
export function routeHours(): number {
  const parts = route();
  const flown = parts?.routeNow();
  return parts && flown ? parts.landsAt(flown) - S.t : 0;
}
export function glideEnds(): { readonly start: Pos; readonly goal: Pos | null } | null {
  const parts = glide();
  const start = parts?.glideStart();
  return parts && start ? { start: start.at, goal: parts.glideGoal() } : null;
}
export const reachOver = () => glide()?.reachPicture() ?? null;

export const landingOf = (spot: Spot): Pos | null => valueOf(landingAt(spot))?.at ?? null;
/** The goal of the open glide, or the landing of the open launch. */
export function landingNow(): Pos | null {
  if (S.pane === 'glide') return glideEnds()?.goal ?? null;
  const open = openPlace(S);
  return open && landingOf(open);
}
