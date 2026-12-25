/**
 * A picture that explains itself. Who gets it has not learned the signs, so it carries words: the call, the reason, the place, the day.
 * One SVG, the same on the page and in the file that is sent.
 */
import { S } from '../../core/state.ts';
import { look } from '../../core/world.ts';
import type { Shot } from './card.ts';
import { launchShot } from './launch.ts';

export { SHOT_W, type Shot } from './card.ts';
export { launchShot } from './launch.ts';
export { pngOf } from './png.ts';

/** What is open, as a picture; null while there is nothing to show yet. Glides and routes bring their own parts along. */
export async function shotNow(): Promise<Shot | null> {
  if (S.pane === 'route' && S.route.points.length > 1) return (await import('./route.ts')).routeShot();
  const glide = S.pane === 'glide' ? (await import('./glide.ts')).glideShot() : null;
  const { site, t } = S;
  if (glide || !site) return glide;
  /* a forecast on its way is not one that nobody has */
  return look(site, t).call.waiting ? null : launchShot(site, t);
}
