/** What the browser tells about the line to the outside. Many say nothing. */
interface Connection {
  readonly type?: string;
  readonly saveData?: boolean;
  readonly effectiveType?: string;
}
const connection = (): Connection => (navigator as Navigator & { readonly connection?: Connection }).connection ?? {};
/** Slow, or the pilot asked to save data: nothing loads that nobody asked for. */
export const isSparse = (): boolean => {
  const { saveData = false, effectiveType = '' } = connection();
  return saveData || effectiveType.includes('2g');
};
export const isOnWifi = (): boolean => connection().type === 'wifi';
