/**
 * The first look comes first: the launches in view and their calls. What it can do without waits for it, because on a slow line it would hold
 * them up: the land under the marks, the parts behind other buttons, the worker.
 */
import { valueOf } from '@av/feed';
import { isBare } from '@av/pilot';
import { beforeDraw } from '../core/run.ts';
import { feed, viewBox } from '../core/world.ts';
import { launchesInView } from '../map/launches.ts';

/** Nobody waits longer than this, ms. */
const PATIENCE_MS = 5000;
function stands(): boolean {
  const all = feed().launches(viewBox());
  const shown = launchesInView();
  if (all.state === 'loading' || shown.some(({ spot, look }) => isBare(spot) || look.call.waiting)) return false;
  /* they are here, but not on the map yet */
  return shown.length > 0 || !valueOf(all)?.length;
}
/** Resolves once it stands. */
export function firstLook(): Promise<void> {
  return new Promise(done => {
    let isDone = false;
    const finish = (): void => {
      isDone = true;
      done();
    };
    setTimeout(finish, PATIENCE_MS);
    beforeDraw(() => {
      if (!isDone && stands()) finish();
    });
  });
}
