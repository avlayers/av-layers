/** The install prompt of the browser. Its event fires once, shortly after the page has loaded. */
interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
}
let prompt: InstallEvent | null = null;
if (typeof addEventListener === 'function')
  addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    prompt = event as InstallEvent;
  });
export const canInstall = (): boolean => prompt !== null;
export function install(): void {
  void prompt?.prompt();
  prompt = null;
}
