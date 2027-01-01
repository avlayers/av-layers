/** How long after the page is shown a new worker's takeover still reloads it. */
export const SHOWN_MS = 3_000;

/** Whether the app runs installed (home screen or desktop app), outside a browser tab: it adopts each update as it lands. */
export const installedApp = (): boolean => typeof matchMedia === 'function' && !matchMedia('(display-mode: browser)').matches;
