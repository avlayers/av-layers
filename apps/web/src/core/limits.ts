/** The limits in use, for values as they are displayed. */
import { strictest, type Limits } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { format } from './format.ts';
import { S, type State } from './state.ts';

/**
 * Those of the sender while a shared forecast is open, else those of the pilot. Without own limits the stricter ones apply after it, so that a
 * shared no does not become a yes.
 */
export function limitsOf({ sent, senderLimits, hasLimits, limits }: State): Limits {
  if (!senderLimits) return limits;
  if (sent) return senderLimits;
  return hasLimits ? limits : strictest(limits, senderLimits);
}
const cache = new Cache<string, Limits>(1);
export function limitsNow(): Limits {
  const { steps } = format();
  const { sent, senderLimits, hasLimits, limits } = S;
  return cache.of('limits', () => ({ ...limitsOf(S), steps }), [sent, senderLimits, hasLimits, limits, steps]);
}
/** The limits as part of a cache key. */
export const limitsKey = (): string => {
  const { wind, gust, land, climb, gap, steps } = limitsNow();
  return [wind, gust, land, climb, gap, steps?.wind, steps?.climb].join();
};
