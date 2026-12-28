import type { GapId } from './gaps.ts';

/**
 * The reason for missing data.
 * - `unserved`: no server supplies the data yet; `gap` names them (gaps.ts)
 * - `outside`: no model covers this place or hour
 * - `offline`: no connection, and there is no saved copy
 * - `failed`: the server returned an error; another request may succeed
 */
type Why = 'unserved' | 'outside' | 'offline' | 'failed';

/** No data, with the reason. */
export interface Blank {
  readonly state: 'blank';
  readonly why: Why;
  readonly gap?: GapId;
  /** True when the server is still building an async post-publish artifact (e.g. `404 xc-not-ready`). */
  readonly preparing?: true;
}
/** Loading, or no data. */
type Lack = { readonly state: 'loading' } | Blank;
/**
 * An answer of the feed: loading, blank or ready. Views handle all three, so missing data are always visible. An answer with several parts
 * is ready with the first of them, and `rest` is the state of the others.
 */
export type Reading<T> = { readonly state: 'ready'; readonly value: T; readonly rest?: Lack } | Lack;

export const ready = <T>(value: T, rest?: Reading<never> | null): Reading<T> =>
  rest ? { state: 'ready', value, rest: rest as Lack } : { state: 'ready', value };
export const LOADING: Reading<never> = { state: 'loading' };
export const blank = (why: Exclude<Why, 'unserved'>): Blank => ({ state: 'blank', why });
/** Post-publish data still being built on the server; retried automatically at a steady cadence. */
export const preparing = (): Blank => ({ state: 'blank', why: 'failed', preparing: true });
/** Data that no server supplies yet. The app shows an area without data. */
export const unserved = (gap: GapId): Blank => ({ state: 'blank', why: 'unserved', gap });

/** Whether the result of a load is a blank. */
export const isBlank = (value: unknown): value is Blank =>
  typeof value === 'object' && value !== null && 'state' in value && value.state === 'blank' && 'why' in value;

export const valueOf = <T>(reading: Reading<T>): T | null => (reading.state === 'ready' ? reading.value : null);
/** The state of the missing part: all of an answer, or the rest of it. Null for a complete one. */
export const lackOf = (reading: Reading<unknown>): Reading<never> | null =>
  reading.state === 'ready' ? (reading.rest ?? null) : reading;
/** The answer once it is complete, for cases where a missing part must not count as none. */
export const whole = <T>(reading: Reading<T>): Reading<T> => lackOf(reading) ?? reading;
/** The first of several states that is final, else the first that is loading. */
export const worstLack = (lacks: readonly (Reading<never> | null)[]): Reading<never> | null =>
  lacks.find(lack => lack?.state === 'blank') ?? lacks.find(lack => lack !== null) ?? null;
/** An answer from several parts: ready with those that are, else the state of the missing ones. */
export function joined<T>(parts: readonly Reading<unknown>[], make: () => T): Reading<T> {
  const lack = worstLack(parts.map(lackOf));
  return lack && !parts.some(({ state }) => state === 'ready') ? lack : ready(make(), lack);
}
/** Whether something is missing because of a failure, so another request may bring it. */
export function hasFailed(reading: Reading<unknown>): boolean {
  const lack = lackOf(reading);
  return lack?.state === 'blank' && !lack.preparing && (lack.why === 'failed' || lack.why === 'offline');
}
/** The value; null if there is none, undefined while it is loading. */
export function known<T>(reading: Reading<T>): T | null | undefined {
  if (reading.state === 'ready') return reading.value;
  return reading.state === 'loading' ? undefined : null;
}
/** The state that blocks a view with several answers: the first final one, else the first that is loading. */
export const missing = (...answers: readonly Reading<unknown>[]): Reading<never> | null =>
  worstLack(answers.map(answer => (answer.state === 'ready' ? null : answer)));
/** Changes the value. Loading and blank stay as they are. */
export const mapReading = <T, U>(reading: Reading<T>, change: (value: T) => U): Reading<U> =>
  reading.state === 'ready' ? ready(change(reading.value), reading.rest) : reading;
