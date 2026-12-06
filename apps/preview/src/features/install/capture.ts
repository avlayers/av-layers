/** Chromium's install event: `prompt()` opens the browser's install dialog once. */
export interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let held: InstallEvent | null = null;

/** The install event that fired before the app loaded, or null. */
export const heldInstallEvent = (): InstallEvent | null => held;

// Attached at boot: the event can fire before the app chunk loads. The app offers it later (install-offer.tsx) instead of the browser's own banner.
globalThis.addEventListener?.('beforeinstallprompt', event => { event.preventDefault(); held = event as InstallEvent; });
