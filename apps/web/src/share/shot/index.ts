/** Pictures to share. The recipient may not know the symbols, so they have the verdict, the reason, the place and the time in words. */
import { assess } from '../../core/assessment.ts';
import { S } from '../../core/state.ts';
import type { Shot } from './card.ts';
import { launchShot } from './launch.ts';

export { SHOT_W, type Shot } from './card.ts';
export { launchShot } from './launch.ts';
export { pngOf } from './png.ts';

/** The open launch, glide or route. Null while it is loading. */
export async function shotNow(): Promise<Shot | null> {
  if (S.pane === 'route' && S.route.points.length > 1) return (await import('./route.ts')).routeShot();
  const glide = S.pane === 'glide' ? (await import('./glide.ts')).glideShot() : null;
  const { site, t } = S;
  if (glide || !site) return glide;
  return assess(site, t).call.waiting ? null : launchShot(site, t);
}
