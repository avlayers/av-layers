// Import-free: the switch that stops saved areas. Its own module, so a page loads it with the worker code alone.
/** How long the switch may take to answer; past it, as on any failure, packs stay on. */
const SWITCH_MS = 10_000;
/** Whether `/sw-off.json` switches saved areas off; the worker checks the same switch on every page load. */
export const switchedOff = (): Promise<boolean> =>
  fetch('/sw-off.json', { cache: 'no-store', signal: AbortSignal.timeout(SWITCH_MS) }).then(response => response.json()).then((body: { off?: unknown }) => body.off === true, () => false);
