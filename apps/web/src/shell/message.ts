import { useLayoutEffect } from 'preact/hooks';
import type { Message } from '@av/state/view';
import { render, S } from '@av/state';

/** An Undo action gets its full lifetime when it becomes reachable again. */
export function useMessage(message: Message, paused: boolean): void {
  useLayoutEffect(() => {
    if (paused) return;
    const timer = setTimeout(
      () => {
        if (S.message !== message) return;
        S.message = null;
        render();
      },
      message.undo ? 5000 : 2200
    );
    return () => clearTimeout(timer);
  }, [message, paused]);
}
