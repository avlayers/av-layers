/** The kind of phone, for links that only some systems open. Anything else counts as a computer. */
export type Device = 'apple' | 'android' | 'other';
/** An iPad identifies itself as a Mac, but no Mac has a touch screen. Tests stand in a navigator with only what they use. */
export function deviceNow(): Device {
  const { userAgent = '', maxTouchPoints = 0 } = navigator as Partial<Navigator>;
  if (/iPhone|iPad|iPod/.test(userAgent) || (userAgent.includes('Macintosh') && maxTouchPoints > 1)) return 'apple';
  return userAgent.includes('Android') ? 'android' : 'other';
}
