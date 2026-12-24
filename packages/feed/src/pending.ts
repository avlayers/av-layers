/** A feed that is still on its way. Every door says "loading" and the clock is the phone's own, so the screens can stand before the first byte of a forecast. */
import { clockAt } from './clock.ts';
import type { Feed } from './feed.ts';
import { LOADING } from './reading.ts';

export function pending(coming: Promise<Feed>, now: () => number = Date.now): Feed {
  const listeners = new Set<() => void>();
  const tell = (): void => {
    for (const listener of listeners) listener();
  };
  let feed: Feed | null = null;
  void coming.then(real => {
    feed = real;
    real.subscribe(tell);
    tell();
  });
  const own: Pick<Feed, 'subscribe' | 'retry' | 'online' | 'clock' | 'finds'> = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    retry() {
      feed?.retry();
    },
    online: true,
    clock: () => clockAt(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', now()),
    finds: ['launch']
  };
  return new Proxy(own as Feed, {
    get: (mine, name) =>
      name === 'subscribe' || !feed ? (Reflect.get(mine, name) ?? (() => LOADING)) : Reflect.get(feed, name)
  });
}
