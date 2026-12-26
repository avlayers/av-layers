/**
 * The first look: the launch of a link with its verdict, then the launches in view with theirs. Everything else loads after it, to keep slow
 * connections free for it.
 */
import { valueOf } from '@av/feed';
import { isBare } from '@av/pilot';
import { assessNow } from '../core/assessment.ts';
import { holdMap, viewFeed } from '../core/feed.ts';
import { beforeDraw } from '../core/run.ts';
import { openPlace, S } from '../core/state.ts';
import { viewBox } from '../core/view.ts';
import { launchesInView } from '../map/launches.ts';
import { requestedPlace } from '../places/open.ts';

/** Longest wait for the launch, which takes this long on a very weak connection and otherwise ends with an error, and for those in view, ms. */
const LAUNCH_MS = 120_000;
const MAP_MS = 5000;

/** The launch of the link has its verdict, or cannot get one. */
function hasLaunch(): boolean {
  if (S.requested) return requestedPlace(S.requested).state === 'blank';
  const open = openPlace(S);
  return !open || !assessNow(open).call.waiting;
}
function hasMap(): boolean {
  const all = viewFeed().launches(viewBox());
  const shown = launchesInView();
  if (all.state === 'loading' || shown.some(({ spot, assessment }) => isBare(spot) || assessment.call.waiting))
    return false;
  /* loaded, but not on the map yet */
  return shown.length > 0 || !valueOf(all)?.length;
}
/** Resolves once something is complete, or after a while. */
function until(isComplete: () => boolean, patience: number): Promise<void> {
  return new Promise(done => {
    let isDone = false;
    const finish = (): void => {
      isDone = true;
      done();
    };
    setTimeout(finish, patience);
    beforeDraw(() => {
      if (!isDone && isComplete()) finish();
    });
  });
}
/** Resolves once it is complete. */
export async function firstLook(isLaunchLinked: boolean): Promise<void> {
  if (isLaunchLinked) {
    holdMap(true);
    await until(hasLaunch, LAUNCH_MS);
    holdMap(false);
  }
  await until(hasMap, MAP_MS);
}
