/** The network connection, as far as the browser tells. */
interface Connection {
  readonly type?: string;
  readonly saveData?: boolean;
  readonly effectiveType?: string;
}
const connection = (): Connection => (navigator as Navigator & { readonly connection?: Connection }).connection ?? {};
/** A slow connection or data saver: only requested data load. */
export const isSavingData = (): boolean => {
  const { saveData = false, effectiveType = '' } = connection();
  return saveData || effectiveType.includes('2g');
};
export const isOnWifi = (): boolean => connection().type === 'wifi';
