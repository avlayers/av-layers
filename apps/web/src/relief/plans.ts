/** The glide or route that is open, as the 3D view needs it. */
import { valueOf } from '@av/feed';
import type { Pos, Spot } from '@av/pilot';
import { bring, later } from '../core/later.ts';
import { S } from '../core/state.ts';
import { landingAt } from '../core/world.ts';
import type { FlightPoint } from './things/index.ts';

const glideParts = later(async () => {
  const [{ glideGoal, glideNow }, { glideStart }, { reachPicture }] = await Promise.all([
    import('../glide/model.ts'),
    import('../glide/start.ts'),
    import('../glide/reach/index.ts')
  ]);
  return { glideGoal, glideNow, glideStart, reachPicture };
});
const routeParts = later(async () => {
  const { landsAt, routeNow } = await import('../route/flight.ts');
  return { landsAt, routeNow };
});
const nothing = (): void => {};
/** null while no glide is open, or while its parts are on their way. */
const glide = () => (S.pane === 'glide' ? bring(glideParts, nothing) : null);
const route = () => (S.pane === 'route' ? bring(routeParts, nothing) : null);

/** Under the ground of the picture by no more than this the wing still flies, m. */
const GRAZES = 20;
function glideLine(): readonly FlightPoint[] {
  const line = glide()?.glideNow()?.line;
  if (!line) return [];
  const { steps, hit } = line;
  return steps.filter(({ z, ground, metres }) => z > ground - GRAZES && (!hit || metres <= hit.metres));
}
/** On a route one flies between the ground and the top of the lift, m over the one and under the other. */
const OVER_GROUND = 180;
const UNDER_TOP = 350;
function routeLine(): readonly FlightPoint[] {
  const stretches = route()?.routeNow()?.stretches ?? [];
  return stretches.flatMap(({ middle, air }) => {
    if (!air) return [];
    const { ground, top } = air;
    return [{ at: middle, z: Math.max(ground + OVER_GROUND, (top ?? ground) - UNDER_TOP), ground }];
  });
}
/** The line through the air; empty while there is none. */
export const flightLine = (): readonly FlightPoint[] => (S.pane === 'glide' ? glideLine() : routeLine());
/** Hours from the start of the open route to its end; 0 without one. */
export function routeHours(): number {
  const parts = route();
  const flown = parts?.routeNow();
  return parts && flown ? parts.landsAt(flown) - S.t : 0;
}
/** Both ends of the open glide. */
export function glideEnds(): { readonly start: Pos; readonly goal: Pos | null } | null {
  const parts = glide();
  const start = parts?.glideStart();
  return parts && start ? { start: start.at, goal: parts.glideGoal() } : null;
}
/** The reach of the open glide, for the ground. */
export const reachOver = () => glide()?.reachPicture() ?? null;

export const landingOf = (spot: Spot): Pos | null => valueOf(landingAt(spot))?.at ?? null;
/** Where the open launch or glide ends. */
export function landingNow(): Pos | null {
  if (S.pane === 'glide') return glideEnds()?.goal ?? null;
  return S.pane === 'launch' && S.site ? landingOf(S.site) : null;
}
