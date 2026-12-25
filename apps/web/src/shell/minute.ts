/** Updates the time every minute, when the app becomes visible, and when the device is online again. */
import type { LiveFeed } from '@av/feed/live';
import { render } from '../core/frames.ts';
import { act } from '../core/run.ts';
import { tick } from '../core/world.ts';

const MINUTE_MS = 60_000;
export function keepTime(live: Promise<LiveFeed>): void {
  let isLoaded = false;
  void live.then(() => {
    isLoaded = true;
  });
  const minute = (): void => {
    if (document.visibilityState !== 'visible') return;
    tick();
    void live.then(feed => feed.renew());
    render();
  };
  document.addEventListener('visibilitychange', minute);
  setInterval(minute, MINUTE_MS);
  addEventListener('online', () => {
    /* some browsers do not request a failed module again, so a missing feed needs a reload */
    if (isLoaded) act('retry');
    else location.reload();
  });
}
