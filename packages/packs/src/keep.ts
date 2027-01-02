// Import-free: whether an iOS browser tab keeps what it stores. Safari may clear a tab's storage; the Home Screen app keeps its own.

/** An iPhone, iPod or iPad: iPadOS reports a Mac user agent, told apart by its touch points. */
export const iosDevice = (ua: string, touchPoints: number): boolean => /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);

/** iPhone and iPad browsers that have Add to Home Screen; in-app browsers (Facebook, Instagram, Google app) do not. */
export function homeScreenBrowser(ua: string, touchPoints: number): boolean {
  return iosDevice(ua, touchPoints) && /Safari\/|CriOS\/|FxiOS\//.test(ua) && !/FBAN|FBAV|Instagram|Line\/|GSA\//.test(ua);
}

/** True in an iOS browser tab (not an installed standalone PWA or non-iOS browser). */
export const iosBrowserTab = (): boolean =>
  homeScreenBrowser(navigator.userAgent, navigator.maxTouchPoints)
  && !(navigator as { standalone?: boolean }).standalone
  && typeof matchMedia === 'function'
  && matchMedia('(display-mode: browser)').matches;

/** Whether the keep line shows while the device holds packs in an iOS browser tab. */
export const keepNoted = (tab: boolean, held: number): boolean => tab && held > 0;
/** Whether the first pack created in an iOS browser tab fires a one-time warn toast. */
export const keepToasted = (tab: boolean, heldBefore: number): boolean => tab && heldBefore === 0;
