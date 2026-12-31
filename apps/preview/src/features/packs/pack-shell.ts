import { PACKS_KEY } from '@av/versions';
import { writeStored } from '../../platform/storage';

/** How long after the page is shown a new worker's takeover still reloads it. */
export const SHOWN_MS = 3_000;

export const SHELL_CACHE = 'av-shell-v1';

export function flagPacks(held: boolean): void {
  writeStored(PACKS_KEY, held ? '1' : null);
}

/** Whether the app runs installed (home screen or desktop app), outside a browser tab: it adopts each update as it lands. */
export const installedApp = (): boolean => typeof matchMedia === 'function' && !matchMedia('(display-mode: browser)').matches;
