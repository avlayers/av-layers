/** The address and the phone's memory follow what is on the screen, once it rests; and the screen follows what another window has kept. */
import { render } from '../core/frames.ts';
import { writeLink } from '../core/link/index.ts';
import { sorry, watch } from '../core/run.ts';
import { S } from '../core/state.ts';
import { catchUp, keep, type Shelf } from '../core/store/index.ts';
import { clockNow, forget } from '../core/world.ts';

const REST_MS = 260;
export function writeBack(root: HTMLElement, shelf: Shelf | null): void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let isTold = false;
  const write = (): void => {
    waiting = undefined;
    const isKept = keep(shelf);
    if (!isKept && !isTold) sorry('save', 'This phone keeps nothing');
    isTold ||= !isKept;
    /* the address of a sent page stays as it was sent */
    if (S.full !== 'guest') history.replaceState(history.state, '', `${location.pathname}${writeLink(S, clockNow())}`);
  };
  const soon = (): void => {
    clearTimeout(waiting);
    waiting = setTimeout(write, REST_MS);
  };
  const follow = (): void => {
    if (!document.hidden && catchUp(shelf)) {
      forget();
      render();
    }
  };
  watch(soon);
  addEventListener('storage', follow);
  document.addEventListener('visibilitychange', follow);
  root.addEventListener('pointerup', soon);
  root.addEventListener('wheel', soon, { passive: true });
  addEventListener('pagehide', () => {
    if (waiting === undefined) return;
    clearTimeout(waiting);
    write();
  });
}
