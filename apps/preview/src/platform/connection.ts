// Import-free: the entry reads it before the map bundle loads.

export type Connection = {
  saveData?: boolean;
  effectiveType?: string;
  type?: string;
  addEventListener?: (type: 'change', listener: () => void) => void;
  removeEventListener?: (type: 'change', listener: () => void) => void;
};
/** True unless the browser reports a Wi-Fi link, the rule packs download by: background hours then stay near the one shown. */
export function offWifi(nav: Navigator | undefined = globalThis.navigator): boolean {
  return (nav as (Navigator & { connection?: Connection }) | undefined)?.connection?.type !== 'wifi';
}
/** True when the browser asks for less data: Save-Data, or a 2G connection. */
export function constrainedNetwork(nav: Navigator | undefined = globalThis.navigator): boolean {
  const connection = (nav as (Navigator & { connection?: Connection }) | undefined)?.connection;
  return connection?.saveData === true || connection?.effectiveType === '2g' || connection?.effectiveType === 'slow-2g';
}
