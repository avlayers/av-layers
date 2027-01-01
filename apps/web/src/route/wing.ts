/** The wing on the profile, and the values at its place in the line above. */
import type { Flight } from '@av/pilot';
import { beat, format, S, update } from '@av/state';
import { followWing, rides } from '../map/ride.ts';
import { wingPosition } from '../paint/profile.ts';
import { metresNow, routeNow, timeAt, wingNow } from './flight.ts';
import { metresUnder } from './profile.ts';

/** Moves the wing. The map follows it. */
export function moveWing(metres: number): void {
  update(S.route, { along: metres, selected: null }, beat);
  followWing(wingNow()?.at);
}
/** Without a selected place the wing rests at the start, because the time bar has the time of the start. */
const alongNow = (): number => metresNow() ?? 0;
/** The attributes of the profile for the keyboard and screen readers. */
export function asWing(flown: Flight) {
  const metres = alongNow();
  const at = timeAt(flown, metres);
  return wingPosition('Position', flown.metres, metres, at === null ? '–' : format().clock(at));
}
export const ride = rides('route', {
  length: () => routeNow()?.metres ?? null,
  along: alongNow,
  under: metresUnder,
  move: moveWing,
  seconds: 24
});
