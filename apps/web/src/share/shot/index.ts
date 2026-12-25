/**
 * A picture that explains itself. Who gets it has not learned the signs, so it carries words: the call, the reason, the place, the day.
 * One SVG, the same on the page and in the file that is sent.
 */
import { S } from '../../core/state.ts';
import type { Shot } from './card.ts';
import { launchShot } from './launch.ts';

export { SHOT_W, type Shot } from './card.ts';
export { launchShot } from './launch.ts';
export { pngOf } from './png.ts';

/** What is open, as a picture; null while there is nothing to show. Glides and routes bring their own parts along. */
export async function shotNow(): Promise<Shot | null> {
  if (S.pane === 'route' && S.route.points.length > 1) return (await import('./route.ts')).routeShot();
  const glide = S.pane === 'glide' ? (await import('./glide.ts')).glideShot() : null;
  return glide ?? (S.site ? launchShot(S.site, S.t) : null);
}
