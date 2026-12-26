/** The wing on the profile. A drag moves it along the route, and the line above it has the values there. */
import { passingAt, type Flight } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { asSlider } from '@av/sky/svg';
import { format } from '../core/format.ts';
import { beat, render } from '../core/frames.ts';
import { assign, isIn3d, S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { slider } from '../core/touch.ts';
import { isInView } from '../core/view.ts';
import { flyTo, isFlying } from '../map/camera.ts';
import { routeNow, wingNow } from './flight.ts';
import { metresUnder } from './profile.ts';

/** Moves the wing. The map follows it to a place that is not on the screen. */
export function moveWing(metres: number): void {
  assign(S.route, { along: metres, selected: null });
  const place = wingNow();
  if (place && !isIn3d() && !isInView(place.at) && !isFlying()) flyTo(place.at);
  beat();
}
/** Distance of the wing from the start, m. It rests there, because the time bar has the time of the start. */
const metresNow = (): number => S.route.along ?? 0;
/** The attributes of the profile for the keyboard and screen readers. */
export function asWing(flown: Flight) {
  const { clock, distance } = format();
  const metres = metresNow();
  const time = clock(hourOf(passingAt(flown, metres).t));
  const range = [0, Math.round(flown.metres)] as const;
  return asSlider({ label: 'Position', now: Math.round(metres), range, text: `${distance(metres)}, ${time}` });
}
/** Step of an arrow key as a share of the route. */
const STEP = 1 / 40;
slider('route', {
  sideways: true,
  move({ x, arg }) {
    const flown = routeNow();
    const w = Number(arg);
    if (flown) moveWing(metresUnder(x * w, w, flown.metres));
  },
  end: render,
  step(by) {
    const flown = routeNow();
    if (flown) moveWing(clamp(metresNow() + by * STEP * flown.metres, 0, flown.metres));
  }
});
