/** What moves between two draws of the app: a beat shows the same as a draw. */
import { expect, it } from 'vitest';
import { beat, endScrub, S, scrubTo, startScrub } from '@av/state';
import { DESKTOP, find, NOON, open, pass, PHONE, resize, settle } from './app.ts';
import { SCREENS } from './screens.ts';

const GLIDE = SCREENS['glide']!;
const ROUTE = SCREENS['route']!;
const flyTo = (along: number) => (): void => {
  S.glide.along = along;
  S.route.along = along;
  beat();
};
/** Less than a step from the open hour, so the hour itself stays. */
function scrub(): void {
  S.still = false;
  startScrub();
  scrubTo(0, NOON + 0.4);
}
it.each([
  ['the wing of a glide', PHONE, GLIDE, '.glide-picture', flyTo(500)],
  ['the wing of a route', PHONE, ROUTE, '.route-side', flyTo(9000)],
  ['the tools of a route', PHONE, ROUTE, '.route-tools', flyTo(9000)],
  ['the hour in a windgram', PHONE, SCREENS['windgram']!, '.sky', scrub],
  ['the time bar', PHONE, SCREENS['launch']!, '.timebar', scrub],
  ['the time line of the week', DESKTOP, SCREENS['map']!, '.weekline', scrub]
])('moves %s', async (_, size, acts, part, move) => {
  resize(size);
  await open(...acts);
  if (S.glide.from) S.glide.goal = [S.glide.from.at[0] + 11, S.glide.from.at[1]];
  await settle();
  /* the wing on the time bar tilts by how far it has moved since the last picture */
  const tilt = part === '.timebar' ? /rotate\(\S+\)/g : '';
  const html = (): string => find(part).outerHTML.replaceAll(tilt, '');
  const before = html();
  move();
  await pass(400);
  const moved = html();
  expect(moved).not.toBe(before);
  await settle();
  expect(moved).toBe(html());
  endScrub();
});
