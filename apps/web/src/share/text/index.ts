/** The open launch, glide or route in words, for the message with a shared link. */
import { S, stillLoading } from '@av/state';
import { launchText } from './launch.ts';

/** As for a known feed value, undefined while loading, null when unavailable. */
export async function textNow(active: () => boolean = () => true): Promise<string | null | undefined> {
  const { pane, site, t } = S;
  const current = () => active() && S.pane === pane && S.t === t;
  if (pane === 'route' && S.route.points.length > 1) {
    const { routeText } = await import('./route.ts');
    return current() ? routeText() : undefined;
  }
  if (pane === 'glide') {
    const { glideText } = await import('./glide.ts');
    return current() ? glideText() : undefined;
  }
  /* The launch text includes the verdict for the day. */
  return site && stillLoading(site, true)?.state !== 'loading' ? launchText(site, t) : undefined;
}
