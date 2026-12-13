/** Marks the worker's stored copy of a forecast discovery answer (`/v1/catalog`, a model's `latest`). */
export const DEVICE_HEADER = 'x-av-device';
/** Marks the worker's own 404 for something the device lacks, so a download never takes it for the API's. */
export const MISS_HEADER = 'x-av-miss';

const DISCOVERY = /\/(catalog|latest)\b/;

/** Whether the device, not the API, gave the last discovery answer the page read: the model chip shows no signal then. */
export let deviceAnswered = false;

/** `fetch` that records whether the device answered forecast discovery (`/v1/catalog`, a model's `latest`). */
export const discoveryFetch: typeof fetch = (input, init) => fetch(input, init).then(response => {
  if (DISCOVERY.test(String(input))) deviceAnswered = response.headers.has(DEVICE_HEADER) || response.headers.has(MISS_HEADER);
  return response;
});
