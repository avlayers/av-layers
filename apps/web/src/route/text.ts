import { routeSpeedNow } from '@av/state/route';

/** The name of the speed that is set. */
export const speedName = (): string => (routeSpeedNow().overGround ? 'Average ground speed' : 'Average speed');
/** Marks a clock string with `≈` (or `about ` when `spoken`) if its arrival is rough. */
export const roughText = (text: string, rough: boolean, spoken = false): string =>
  rough ? `${spoken ? 'about ' : '≈'}${text}` : text;
