/** The browser's own offer to put the app on the phone. It comes once, soon after the page, so it is kept from the start. */
interface Offer extends Event {
  prompt(): Promise<unknown>;
}
let offer: Offer | null = null;
if (typeof addEventListener === 'function')
  addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    offer = event as Offer;
  });
export const canInstall = (): boolean => offer !== null;
/** A browser takes an offer up once. */
export function install(): void {
  void offer?.prompt();
  offer = null;
}
