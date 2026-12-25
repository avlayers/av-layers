/** Now moves on: every minute, when the phone wakes up, and when the signal comes back. */
import type { LiveFeed } from '@av/feed/live';
import { render } from '../core/frames.ts';
import { act } from '../core/run.ts';
import { tick } from '../core/world.ts';

const MINUTE_MS = 60_000;
export function keepTime(live: Promise<LiveFeed>): void {
  let isHere = false;
  void live.then(() => {
    isHere = true;
  });
  const minute = (): void => {
    if (document.visibilityState !== 'visible') return;
    tick();
    /* a newer forecast may be out */
    void live.then(feed => feed.renew());
    render();
  };
  document.addEventListener('visibilitychange', minute);
  setInterval(minute, MINUTE_MS);
  addEventListener('online', () => {
    /* some browsers never ask twice for a file that failed: without the feed only a new start helps */
    if (isHere) act('retry');
    else location.reload();
  });
}
