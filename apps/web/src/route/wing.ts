/** The wing on the profile, and the values at its place in the line above. */
import type { Flight } from '@av/pilot';
import { asSlider } from '@av/sky/svg';
import { format } from '../core/format.ts';
import { assign, S } from '../core/state.ts';
import { followWing, rides } from '../map/ride.ts';
import { metresNow, routeNow, timeAt, wingNow } from './flight.ts';
import { metresUnder } from './profile.ts';

/** Moves the wing. The map follows it. */
export function moveWing(metres: number): void {
  assign(S.route, { along: metres, selected: null });
  followWing(wingNow()?.at);
}
/** Without a selected place the wing rests at the start, because the time bar has the time of the start. */
const alongNow = (): number => metresNow() ?? 0;
/** The attributes of the profile for the keyboard and screen readers. */
export function asWing(flown: Flight) {
  const { clock, distance } = format();
  const metres = alongNow();
  const at = timeAt(flown, metres);
  const time = at === null ? '–' : clock(at);
  const range = [0, Math.round(flown.metres)] as const;
  return asSlider({ label: 'Position', now: Math.round(metres), range, text: `${distance(metres)}, ${time}` });
}
export const ride = rides('route', {
  length: () => routeNow()?.metres ?? null,
  along: alongNow,
  under: metresUnder,
  move: moveWing,
  seconds: 24
});
