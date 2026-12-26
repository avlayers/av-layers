/** The wing on the profile. A drag moves it along the route, and shows the values there. */
import { nameOf, passingAt, type Flight } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { asSlider } from '@av/sky/svg';
import { format } from '../core/format.ts';
import { beat, render } from '../core/frames.ts';
import { assign, isIn3d, S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { slider } from '../core/touch.ts';
import { isInView } from '../core/view.ts';
import { flyTo, isFlying } from '../map/camera.ts';
import { pointAt } from '../parts/Reading.tsx';
import { Climb, Push } from './cells.tsx';
import { routeNow, wingNow } from './flight.ts';
import { metresUnder } from './profile.ts';
import { restOn } from './way.ts';

/** The time, the height of the wing, and the air there. */
function Values() {
  const place = wingNow();
  if (!place) return null;
  const { clock, altitude } = format();
  const { stretch, t, z } = place;
  const { air, wind, tailwind, reason, verdict } = stretch;
  return (
    <>
      <b>{clock(hourOf(t))}</b>
      {z !== null && <span>{altitude(z)}</span>}
      {air && <Push of={wind && tailwind} />}
      {air && <Climb rate={air.hour.lift.climb} />}
      {reason && <em data-verdict={verdict}>{nameOf(reason)}</em>}
    </>
  );
}
/** Moves the wing. The map follows it to a place that is not on the screen. */
export function moveWing(metres: number): void {
  assign(S.route, { along: metres, selected: null });
  const place = wingNow();
  if (place && !isIn3d() && !isInView(place.at) && !isFlying()) flyTo(place.at);
  beat();
}
/** Distance of the wing from the start, m, also at rest. */
const metresNow = ({ way }: Flight): number => S.route.along ?? restOn(way) ?? 0;
/** The attributes of the profile for the keyboard and screen readers. */
export function asWing(flown: Flight) {
  const { clock, distance } = format();
  const metres = metresNow(flown);
  const time = clock(hourOf(passingAt(flown, metres).t));
  const range = [0, Math.round(flown.metres)] as const;
  return asSlider({ label: 'Position', now: Math.round(metres), range, text: `${distance(metres)}, ${time}` });
}
/** Step of an arrow key as a share of the route. */
const STEP = 1 / 40;
slider('route', {
  sideways: true,
  move({ x, arg, clientX, clientY }) {
    const flown = routeNow();
    if (!flown) return;
    const w = Number(arg);
    moveWing(metresUnder(x * w, w, flown.metres));
    pointAt({ finger: [clientX, clientY], values: () => <Values /> });
  },
  end() {
    pointAt(null);
    render();
  },
  step(by) {
    const flown = routeNow();
    if (flown) moveWing(clamp(metresNow(flown) + by * STEP * flown.metres, 0, flown.metres));
  }
});
