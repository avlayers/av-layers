import { framePath, runSuffix } from '@av/contracts/paths';
import { DEVICE_HEADER, deviceMiss, MISS_HEADER, PACK_CHANNEL } from '@av/packs/reply';

const DISCOVERY = /\/(catalog|latest)\b/;
/** How long a device miss answers again without asking, as the worker's `NETWORK_DOWN_MS`: 10 s left a third of the repeats at zoom 9. */
const MISS_MS = 30_000;

/** URLs the device lacked while the network failed, and until when: offline, each pan asks again for the same chunks at a pack's edge. */
let misses: Map<string, number> | undefined;

/** Whether the device lately lacked a native wind chunk anywhere in `buildId`: a pack holds them only near saved launches. */
export function windDetailMissed(buildId: string): boolean {
  const run = framePath(runSuffix(buildId), ''), now = Date.now();
  for (const [url, until] of misses ?? []) {
    if (until <= now) misses!.delete(url);
    else if (url.includes(run) && url.includes('/wind/')) return true;
  }
  return false;
}

/** `fetch` that replays recent device `misses` and clears them when the API answers forecast discovery (`/v1/catalog`, a model's `latest`). */
export const discoveryFetch: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input), until = misses?.get(url);
  if (until !== undefined) {
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (until > Date.now()) return signal?.aborted ? Promise.reject(signal.reason) : Promise.resolve(deviceMiss());
    misses!.delete(url);
  }
  return fetch(input, init).then(response => {
    if (DISCOVERY.test(url)) {
      const answered = response.headers.has(DEVICE_HEADER) || response.headers.has(MISS_HEADER);
      // The API answered: the network is back, and the worker can fetch what the device lacks.
      if (!answered) misses?.clear();
    } else if (response.status === 404 && response.headers.has(MISS_HEADER)) {
      if (!misses) {
        const memo = misses = new Map(), clear = () => { memo.clear(); };
        globalThis.addEventListener?.('online', clear);
        if (typeof BroadcastChannel === 'function') new BroadcastChannel(PACK_CHANNEL).onmessage = clear;
      }
      if (misses.size >= 1024) misses.clear();
      misses.set(url, Date.now() + MISS_MS);
    }
    return response;
  });
};
