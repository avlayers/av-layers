/** Marks the worker's stored copy of a forecast discovery answer (`/v1/catalog`, a model's `latest`). */
export const DEVICE_HEADER = 'x-av-device';
/** Marks the worker's own 404 for something the device lacks, so a download never takes it for the API's. */
export const MISS_HEADER = 'x-av-miss';
/** Announces offline pack changes between tabs, the app, and the service worker. */
export const PACK_CHANNEL = 'av-packs';

/** The worker's answer for what the device lacks and the network could not give: the API's 404, which the loaders already handle. */
export const deviceMiss = (): Response => Response.json({ type: 'urn:windy-av:unknown-resource', title: 'unknown-resource', status: 404, detail: 'Not held on this device' },
  { status: 404, headers: { 'cache-control': 'no-store', [MISS_HEADER]: '1', 'access-control-expose-headers': MISS_HEADER } });

const DISCOVERY = /\/(catalog|latest)\b/;
/** How long a device miss answers again without asking, as the worker's `NETWORK_DOWN_MS`: 10 s left a third of the repeats at zoom 9. */
const MISS_MS = 30_000;

/** Whether the device, not the API, gave the last discovery answer the page read: the model chip shows no signal then. */
export let deviceAnswered = false;
let deviceListeners: Set<(answered: boolean) => void> | undefined;
/** Subscribes to changes in `deviceAnswered`; returns an unsubscribe function. */
export const onDeviceAnswered = (listener: (answered: boolean) => void): (() => void) => {
  (deviceListeners ??= new Set()).add(listener);
  return () => { deviceListeners?.delete(listener); };
};

/** URLs the device lacked while the network failed, and until when: offline, each pan asks again for the same chunks at a pack's edge. */
let misses: Map<string, number> | undefined;

/** Whether the device lately lacked a native wind chunk anywhere in `buildId`: a pack holds them only near saved launches. */
export function windDetailMissed(buildId: string): boolean {
  const run = `/runs/${encodeURIComponent(buildId)}/data/`, now = Date.now();
  for (const [url, until] of misses ?? []) {
    if (until <= now) misses!.delete(url);
    else if (url.includes(run) && url.includes('/wind/')) return true;
  }
  return false;
}

/** `fetch` that records whether the device answered forecast discovery (`/v1/catalog`, a model's `latest`), and replays `misses`. */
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
      if (answered !== deviceAnswered) {
        deviceAnswered = answered;
        deviceListeners?.forEach(listener => listener(answered));
      }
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
