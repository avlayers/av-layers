/** The address and the phone's memory follow what is on the screen, once it rests. */
import { writeLink } from '../core/link/index.ts';
import { watch } from '../core/run.ts';
import { S } from '../core/state.ts';
import { keep, type Shelf } from '../core/store/index.ts';
import { clockNow } from '../core/world.ts';

const REST_MS = 260;
export function writeBack(root: HTMLElement, shelf: Shelf | null): void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const write = (): void => {
    waiting = undefined;
    keep(shelf);
    /* the address of a sent page stays as it was sent */
    if (S.full !== 'guest') history.replaceState(null, '', `${location.pathname}${writeLink(S, clockNow())}`);
  };
  const soon = (): void => {
    clearTimeout(waiting);
    waiting = setTimeout(write, REST_MS);
  };
  watch(soon);
  root.addEventListener('pointerup', soon);
  root.addEventListener('wheel', soon, { passive: true });
  addEventListener('pagehide', () => {
    if (waiting === undefined) return;
    clearTimeout(waiting);
    write();
  });
}
