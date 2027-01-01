/** Pictures to share. The recipient may not know the symbols, so they have the verdict, the reason, the place and the time in words. */
import { S, stillLoading } from '@av/state';
import type { Shot } from './card.ts';
import { launchShot } from './launch.ts';

export { SHOT_W, type Shot } from './card.ts';
export { launchShot } from './launch.ts';
export { pngOf } from './png.ts';

/** The open launch, glide or route. As for a known feed value, undefined while loading, null when unavailable. */
export async function shotNow(): Promise<Shot | null | undefined> {
  if (S.pane === 'route' && S.route.points.length > 1) return (await import('./route.ts')).routeShot();
  if (S.pane === 'glide') return (await import('./glide.ts')).glideShot();
  const { site, t } = S;
  /* it has the hours of the day below */
  return site && stillLoading(site, true)?.state !== 'loading' ? launchShot(site, t) : undefined;
}
