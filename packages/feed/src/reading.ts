import type { GapId } from './gaps.ts';

/**
 * Why there is nothing to show.
 *  - `unserved`: no server has it yet; `gap` names what is missing (gaps.ts)
 *  - `outside`: no model covers this place or hour
 *  - `offline`: no signal, and the phone holds no copy
 *  - `failed`: the server did not answer properly; asking again may help
 */
type Why = 'unserved' | 'outside' | 'offline' | 'failed';

/** What a door to the outside answers. Every screen has to handle all three, so nothing is left out in silence. */
export type Reading<T> =
  | { readonly state: 'ready'; readonly value: T }
  | { readonly state: 'loading' }
  | { readonly state: 'blank'; readonly why: Why; readonly gap?: GapId };

export const ready = <T>(value: T): Reading<T> => ({ state: 'ready', value });
export const LOADING: Reading<never> = { state: 'loading' };
export const blank = (why: Exclude<Why, 'unserved'>): Reading<never> => ({ state: 'blank', why });
/** A blank spot: the screen keeps its place until a server fills it. */
export const unserved = (gap: GapId): Reading<never> => ({ state: 'blank', why: 'unserved', gap });

export const valueOf = <T>(reading: Reading<T>): T | null => (reading.state === 'ready' ? reading.value : null);
/** The value; null where there is none, undefined while it is on its way. */
export function known<T>(reading: Reading<T>): T | null | undefined {
  if (reading.state === 'ready') return reading.value;
  return reading.state === 'loading' ? undefined : null;
}
/** What a screen made of several answers waits for: the first that will not come, else the first on its way. */
export const missing = (...answers: readonly Reading<unknown>[]): Reading<never> | null =>
  (answers.find(({ state }) => state === 'blank') ??
    answers.find(({ state }) => state === 'loading') ??
    null) as Reading<never> | null;
/** The same reading with its value changed; loading and blank pass through. */
export const mapReading = <T, U>(reading: Reading<T>, change: (value: T) => U): Reading<U> =>
  reading.state === 'ready' ? ready(change(reading.value)) : reading;
