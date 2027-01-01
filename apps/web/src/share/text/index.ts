/** The open launch, glide or route in words, for the message with a shared link. */
import { S, stillLoading } from '@av/state';
import { launchText } from './launch.ts';

/** As for a known feed value, undefined while loading, null when unavailable. */
export async function textNow(): Promise<string | null | undefined> {
  if (S.pane === 'route' && S.route.points.length > 1) return (await import('./route.ts')).routeText();
  if (S.pane === 'glide') return (await import('./glide.ts')).glideText();
  const { site, t } = S;
  /* it has the verdict of the day */
  return site && stillLoading(site, true)?.state !== 'loading' ? launchText(site, t) : undefined;
}
