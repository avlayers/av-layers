/** The wing on the side view of a glide, and on the map. */
import { glidingAt, type Glide } from '@av/pilot';
import { asSlider } from '@av/sky/svg';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { followWing, rides } from '../map/ride.ts';
import { glideNow } from './model.ts';
import { metresUnder } from './profile.ts';

/** Where the wing is. It rests at the start. */
export const wingOn = (line: Glide): ReturnType<typeof glidingAt> =>
  glidingAt(line, line.hasWind ? (S.glide.along ?? 0) : 0);
/** Its height above the ground, m. At the start it is the one that is set there, and not the one over the ground of the picture. */
export const heightOf = ({ metres, z, ground }: ReturnType<typeof wingOn>): number =>
  metres ? Math.max(0, z - ground) : S.glide.startHeight;
const lineNow = (): Glide | null => {
  const line = glideNow()?.line;
  return line?.hasWind ? line : null;
};
export function moveWing(metres: number): void {
  const line = lineNow();
  if (!line) return;
  S.glide.along = metres;
  followWing(wingOn(line).at);
}
/** The attributes of the side view for the keyboard and screen readers. */
export function asWing(line: Glide) {
  const { distance, rise } = format();
  const here = wingOn(line);
  const range = [0, Math.round(line.metres)] as const;
  const text = `${distance(here.metres)}, ${rise(heightOf(here))} AGL`;
  return asSlider({ label: 'Position on the glide', now: Math.round(here.metres), range, text });
}
export const ride = rides('glide', {
  length: () => lineNow()?.metres ?? null,
  along: () => S.glide.along ?? 0,
  under: metresUnder,
  move: moveWing,
  seconds: 10
});
