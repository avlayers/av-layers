/** Writes the view to the address and to the storage once it rests, and reads what other windows have stored. */
import { clockNow } from '../core/clock.ts';
import { invalidate } from '../core/feed.ts';
import { render } from '../core/frames.ts';
import { writeLink } from '../core/link/index.ts';
import { toastError, watch } from '../core/run.ts';
import { S } from '../core/state.ts';
import { save, syncWindows, type Store } from '../core/store/index.ts';

const REST_MS = 260;
export function writeBack(root: HTMLElement, store: Store | null): void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const write = (): void => {
    waiting = undefined;
    if (!save(store)) toastError('save', 'Saving failed on this device');
    /* the address of an opened link stays as it is */
    if (S.full !== 'shared' && S.full !== 'pickup')
      history.replaceState(history.state, '', `${location.pathname}${writeLink(S, clockNow())}`);
  };
  const soon = (): void => {
    clearTimeout(waiting);
    waiting = setTimeout(write, REST_MS);
  };
  const follow = (): void => {
    if (!document.hidden && syncWindows(store)) {
      invalidate();
      render();
    }
  };
  watch(soon);
  addEventListener('storage', follow);
  document.addEventListener('visibilitychange', follow);
  /* gestures and sliders change the state without a command */
  root.addEventListener('pointerup', soon);
  root.addEventListener('keyup', soon);
  root.addEventListener('wheel', soon, { passive: true });
  addEventListener('pagehide', () => {
    if (waiting === undefined) return;
    clearTimeout(waiting);
    write();
  });
}
