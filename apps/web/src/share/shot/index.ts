/** Pictures to share. The recipient may not know the symbols, so they have the verdict, the reason, the place and the time in words. */
import { dataVersion, S, stillLoading } from '@av/state';
import type { Shot } from './card.ts';
import { launchShot } from './launch.ts';

export { SHOT_W, type Shot } from './card.ts';
export { launchShot } from './launch.ts';

/** The open launch, glide or route. As for a known feed value, undefined while loading, null when unavailable. */
export async function shotNow(): Promise<Shot | null | undefined> {
  const {
    pane,
    site,
    t,
    glide,
    route: { points }
  } = S;
  const version = dataVersion();
  const current = () => S.pane === pane && S.t === t && dataVersion() === version;
  if (pane === 'route' && points.length > 1) {
    const { routeShot } = await import('./route.ts');
    return current() && S.route.points === points ? routeShot() : undefined;
  }
  if (pane === 'glide') {
    const { glideShot } = await import('./glide.ts');
    return current() && S.glide === glide ? glideShot() : undefined;
  }
  /* it has the hours of the day below */
  return site && stillLoading(site, true)?.state !== 'loading' ? launchShot(site, t) : undefined;
}
