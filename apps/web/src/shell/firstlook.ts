/** The first look: the launches in view with their verdicts. Everything else loads after it, to keep slow connections free for it. */
import { valueOf } from '@av/feed';
import { isBare } from '@av/pilot';
import { beforeDraw } from '../core/run.ts';
import { feed, viewBox } from '../core/world.ts';
import { launchesInView } from '../map/launches.ts';

/** Longest wait for it, ms. */
const TIMEOUT_MS = 5000;
function isComplete(): boolean {
  const all = feed().launches(viewBox());
  const shown = launchesInView();
  if (all.state === 'loading' || shown.some(({ spot, look }) => isBare(spot) || look.call.waiting)) return false;
  /* loaded, but not on the map yet */
  return shown.length > 0 || !valueOf(all)?.length;
}
/** Resolves once it is complete. */
export function firstLook(): Promise<void> {
  return new Promise(done => {
    let isDone = false;
    const finish = (): void => {
      isDone = true;
      done();
    };
    setTimeout(finish, TIMEOUT_MS);
    beforeDraw(() => {
      if (!isDone && isComplete()) finish();
    });
  });
}
