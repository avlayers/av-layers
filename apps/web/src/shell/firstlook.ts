/**
 * The first look: the launch of a link with its verdict, then the launches in view with theirs and the layer. Everything else loads after it,
 * also the land and the week in the time bar, to keep slow connections and slow phones free for it.
 */
import { valueOf } from '@av/feed';
import { isOnlyNamed } from '@av/pilot';
import { assessNow } from '../core/assessment.ts';
import { hold, viewFeed } from '../core/feed.ts';
import { nextFrame } from '../core/frames.ts';
import { beforeDraw } from '../core/run.ts';
import { siteNow } from '../core/placeat.ts';
import { S, shownLayer } from '../core/state.ts';
import { isMapCovered, viewBox } from '../core/view.ts';
import { layerReading } from '../map/fields.ts';
import { launchesInView } from '../map/launches.ts';
import { hidesMap, isMapHidden } from '../parts/pane/index.ts';

/** Longest wait for the launch, which takes this long on a very weak connection and otherwise ends with an error, and for those in view, ms. */
const LAUNCH_MS = 120_000;
const MAP_MS = 5000;

/** The launch of the link has its verdict, or cannot get one. */
function hasLaunch(): boolean {
  if (S.pane !== 'launch') return true;
  const site = siteNow();
  return site.state === 'ready' ? !assessNow(site.value).call.waiting : site.state === 'blank';
}
function hasMap(): boolean {
  if (isMapCovered() || isMapHidden() || hidesMap()) return true;
  const layer = shownLayer();
  if (layer && layer !== 'xc' && layerReading(layer).state === 'loading') return false;
  const all = viewFeed().launches(viewBox());
  const shown = launchesInView();
  /* a launch that waits for its terrain does not count: the land loads after this and needs the same tiles */
  if (all.state === 'loading' || shown.some(({ spot, assessment }) => !isOnlyNamed(spot) && assessment.call.waiting))
    return false;
  /* loaded, but not on the map yet */
  return shown.length > 0 || !valueOf(all)?.length;
}
/** Resolves once something is complete, or after a while. */
function until(isComplete: () => boolean, patience: number): Promise<void> {
  return new Promise(done => {
    let isDone = false;
    const finish = (): void => {
      if (isDone) return;
      isDone = true;
      clearTimeout(timer);
      done();
    };
    const check = (): void => {
      if (!isDone && isComplete()) finish();
    };
    const timer = setTimeout(finish, patience);
    /* the launches on the map are updated at the end of a draw */
    beforeDraw(() => {
      if (!isDone) nextFrame(check);
    });
  });
}
/** Downloads the map library with a low priority. It runs after the first look. The links are from vite.config.ts. */
export function preloadLand(): void {
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="later"]')) link.rel = 'modulepreload';
}
/** Resolves once it is complete. */
export async function firstLook(isLaunchLinked: boolean): Promise<void> {
  hold('bars', true);
  if (isLaunchLinked) {
    hold('map', true);
    await until(hasLaunch, LAUNCH_MS);
    hold('map', false);
  }
  await until(hasMap, MAP_MS);
  hold('bars', false);
}
