import type { GapId } from './gaps.ts';

/**
 * Why there is nothing to show.
 *  - `unserved`: no server has it yet; `gap` names what is missing (gaps.ts)
 *  - `outside`: no model covers this place or hour
 *  - `offline`: no signal, and the phone holds no copy
 *  - `failed`: the server did not answer properly; asking again may help
 */
type Why = 'unserved' | 'outside' | 'offline' | 'failed';

/** Nothing at all, and why. */
export interface Blank {
  readonly state: 'blank';
  readonly why: Why;
  readonly gap?: GapId;
}
/** Nothing yet, or nothing at all. */
type Lack = { readonly state: 'loading' } | Blank;
/**
 * What a door to the outside answers. Every screen has to handle all three, so nothing is left out in silence. An answer made of several
 * pieces is ready with the first of them; `rest` is what the others wait for.
 */
export type Reading<T> = { readonly state: 'ready'; readonly value: T; readonly rest?: Lack } | Lack;

export const ready = <T>(value: T, rest?: Reading<never> | null): Reading<T> =>
  rest ? { state: 'ready', value, rest: rest as Lack } : { state: 'ready', value };
export const LOADING: Reading<never> = { state: 'loading' };
export const blank = (why: Exclude<Why, 'unserved'>): Blank => ({ state: 'blank', why });
/** A blank spot: the screen keeps its place until a server fills it. */
export const unserved = (gap: GapId): Blank => ({ state: 'blank', why: 'unserved', gap });

/** Tells a load that found nothing from one that brings a value. */
export const isBlank = (value: unknown): value is Blank =>
  typeof value === 'object' && value !== null && 'state' in value && value.state === 'blank' && 'why' in value;

export const valueOf = <T>(reading: Reading<T>): T | null => (reading.state === 'ready' ? reading.value : null);
/** What does not come, or not yet: all of an answer, or the rest of it. null once it is whole. */
export const lackOf = (reading: Reading<unknown>): Reading<never> | null =>
  reading.state === 'ready' ? (reading.rest ?? null) : reading;
/** The answer once every piece of it is here: for whatever must not take "not here" for "none". */
export const whole = <T>(reading: Reading<T>): Reading<T> => lackOf(reading) ?? reading;
/** The first of several lacks that will not go away by waiting, else the first that will. */
export const worstLack = (lacks: readonly (Reading<never> | null)[]): Reading<never> | null =>
  lacks.find(lack => lack?.state === 'blank') ?? lacks.find(lack => lack !== null) ?? null;
/** The value; null where there is none, undefined while it is on its way. */
export function known<T>(reading: Reading<T>): T | null | undefined {
  if (reading.state === 'ready') return reading.value;
  return reading.state === 'loading' ? undefined : null;
}
/** What a screen made of several answers waits for: the first that will not come, else the first on its way. */
export const missing = (...answers: readonly Reading<unknown>[]): Reading<never> | null =>
  worstLack(answers.map(answer => (answer.state === 'ready' ? null : answer)));
/** The same reading with its value changed; loading and blank pass through. */
export const mapReading = <T, U>(reading: Reading<T>, change: (value: T) => U): Reading<U> =>
  reading.state === 'ready' ? ready(change(reading.value), reading.rest) : reading;
