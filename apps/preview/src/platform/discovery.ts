/** Marks the worker's stored copy of a forecast discovery answer (`/v1/catalog`, a model's `latest`). */
export const DEVICE_HEADER = 'x-av-device';
/** Marks the worker's own 404 for something the device lacks, so a download never takes it for the API's. */
export const MISS_HEADER = 'x-av-miss';
const DISCOVERY = /\/v1\/(catalog|models\/[^/]+\/latest)\b/;

/** Whether the device, not the API, gave the last discovery answer the page read: the model chip shows no signal then. */
export let deviceAnswered = false;

/** Records, from the response to `url`, whether the device answered forecast discovery. */
export function noteDiscovery(url: string, response: Response): void {
  if (DISCOVERY.test(url)) deviceAnswered = response.headers.has(DEVICE_HEADER) || response.headers.has(MISS_HEADER);
}
