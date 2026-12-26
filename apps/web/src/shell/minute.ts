/** Updates the time every minute, when the app becomes visible, and when the device is online again. */
import { hasMissingParts } from '@av/feed';
import type { LiveFeed } from '@av/feed/live';
import { MINUTE_MS } from '@av/sky/math';
import { tick } from '../core/clock.ts';
import { render } from '../core/frames.ts';
import { act } from '../core/run.ts';
import { reloadIfServed } from './reload.ts';

export function keepTime(live: Promise<LiveFeed>): void {
  const minute = (): void => {
    if (document.visibilityState !== 'visible') return;
    tick();
    void live.then(feed => feed.renew());
    render();
  };
  document.addEventListener('visibilitychange', minute);
  setInterval(minute, MINUTE_MS);
  addEventListener('online', () => {
    /* some browsers do not request a failed module again */
    if (hasMissingParts()) void reloadIfServed();
    act('retry');
  });
}
