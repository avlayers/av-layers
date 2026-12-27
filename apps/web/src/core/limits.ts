/** The limits in use, for values as they are displayed. */
import { formatter, strainAloft, strictest, windVerdict, type Limits, type Units, type Verdict } from '@av/pilot';
import { verdictOf, type Strain } from '@av/sky';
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
/* The judgement keeps the sender's rounding while the labels use the reader's units. */
export const limitUnit = ({ senderLimits, sent, hasLimits, units }: State): Units['wind'] =>
  senderLimits && (sent || !hasLimits) ? senderLimits.unit : units.wind;

const cache = new Cache<string, Limits>(1);
export function limitsNow(): Limits {
  const wind = limitUnit(S);
  const { sent, senderLimits, hasLimits, limits, units } = S;
  return cache.of(
    'limits',
    () => {
      const { step } = wind === units.wind ? format() : formatter({ ...units, wind });
      return { ...limitsOf(S), step };
    },
    [sent, senderLimits, hasLimits, limits, wind]
  );
}
/** For the wind in the air. */
export const strainNow = (): Strain => strainAloft(limitsNow());
export const verdictAloft = (speed: number): Verdict => verdictOf(strainNow()(speed));
/** For the wind at launch, which has the limits themselves. Unknown gusts are null. */
export const verdictAtLaunch = (speed: number, gust: number | null): Verdict => windVerdict(limitsNow(), speed, gust);
/** The limits as part of a cache key. */
export const limitsKey = (): string => {
  const { wind, gust, step } = limitsNow();
  return [wind, gust, step].join();
};
