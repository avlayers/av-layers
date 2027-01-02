/** One cached answer of a `RequestCache`, and what loading ahead keeps of it. */
import { LOADING, ready, type Blank, type Reading } from '../reading.ts';
import { Limiter } from './limiter.ts';

/**
 * Returns a value, or a blank with the reason. `publish` publishes a partial result while the rest is loading. `before` is the partial
 * result of an earlier attempt that failed: the load continues from it, or releases it once it has a better one.
 */
export type Load<T> = (
  signal: AbortSignal,
  publish: (value: T) => void,
  before: T | null,
  /** Check again before making room. A request started on screen can now belong only to look-ahead. */
  isVisible: () => boolean,
  /** Promote background map transports in place, including loads waiting for memory. */
  onPromote: (promote: () => void) => void
) => Promise<T | Blank>;
export interface ReadOptions<T> {
  /** Greatest number of cached answers of this kind. Visible ones are always kept. */
  readonly max?: number;
  /** For variable-size answers, charge in these units instead of counting each as one. */
  readonly weight?: (value: T) => number;
  /** Greatest number of simultaneous requests of this kind. */
  readonly atOnce?: number;
  /** A successful `undefined` means still pending. Recheck after this many ms, only on the next online read. */
  readonly refreshPendingAfter?: number;
  /** Releases the resources of an answer when it is removed. */
  readonly release?: (value: T) => void;
  /**
   * Delay before the request, ms, if an earlier draw has asked for another answer of this kind less than this ago. It is not sent if nobody
   * needs it any more, so scrubbing loads only the first and the last hour.
   */
  readonly wait?: number;
  /** Reads one side of the map's hourly blend. A rapid scrub can pass it before the blend ends. */
  readonly blend?: boolean;
  /** A complete answer shown on screen gets the same grace against trimming as one loaded ahead. */
  readonly keepOnRead?: boolean;
  /** Reads the same data from a newer run, which has another key. */
  readonly repeat?: () => unknown;
}
export interface Entry {
  /** The latest version of the request. */
  load: Load<unknown>;
  options: ReadOptions<unknown>;
  readonly controller: AbortController;
  reading: Reading<unknown>;
  /** Time of the last read, ms. */
  lastRead: number;
  /** Draw showing this neighbour while its exact view loads. It can still yield to memory pressure. */
  besideAt?: number;
  /** The running request. */
  running: Promise<void> | null;
  /** Number of failures in a row. */
  failures: number;
  /** Time of the next retry or refresh, ms. Infinity for a final answer. */
  retryAt: number;
  /** Last read with grace against trimming. A visible read ends ownership by the pass of `ahead`. */
  keptAt: number;
  keptPass: number;
  /** The load belongs to `ahead` until the screen takes it over. */
  isAhead: boolean;
  promotions?: (() => void)[];
  /** The pass of `ahead` in which it failed: that pass does not start it again. */
  failedPass: number;
}
const unread = (): Omit<Entry, 'load' | 'options'> => ({
  lastRead: -Infinity,
  controller: new AbortController(),
  reading: LOADING,
  running: null,
  failures: 0,
  retryAt: Infinity,
  keptAt: -Infinity,
  keptPass: -1,
  isAhead: false,
  failedPass: NaN
});
export const isDue = (held: Entry | undefined, now: number, online: () => boolean): boolean =>
  !held || (now >= held.retryAt && (held.failures > 0 || online()));
/** Pending data can have a usable fallback, so leave prefetch and the failure timer alone. */
export const refreshAt = (value: unknown, options: ReadOptions<unknown>, clock: () => number): number =>
  value === undefined && options.refreshPendingAfter ? clock() + options.refreshPendingAfter : Infinity;

export interface Kind {
  /** Ordered by the last read. */
  readonly entries: Map<string, Entry>;
  readonly max: number;
  readonly weight: ReadOptions<unknown>['weight'];
  readonly limiter: Limiter | null;
  /** The last draw with new requests that can wait: its time, ms, and whether it came soon after the one before. */
  lastAsked: { readonly at: number; readonly isSoon: boolean };
}

const MAX = 40;
export const kindOf = ({ max = MAX, atOnce, weight }: ReadOptions<unknown>): Kind => ({
  entries: new Map<string, Entry>(),
  max,
  weight,
  limiter: atOnce ? new Limiter(atOnce) : null,
  lastAsked: { at: -Infinity, isSoon: false }
});

/** A blend can keep reading an hour after selection moves on. During rapid crossings wait on the selection instead. */
export function mapScrub(wait: number, notify: () => void) {
  let hour: number | undefined;
  let changedAt = -Infinity;
  let readyAt = -Infinity;
  let wake: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(wake);
    wake = undefined;
  };
  return {
    released: false,
    get waiting() {
      return wake !== undefined;
    },
    begin(next: number | undefined, now: number) {
      this.released = next === undefined && this.waiting;
      if (next === hour) return;
      cancel();
      readyAt = next !== undefined && hour !== undefined && now - changedAt < wait ? now + wait : -Infinity;
      changedAt = now;
      hour = next;
    },
    /** Only a cold visible map read needs a redraw on a stationary hold. */
    admit<T>(found: Entry | undefined, visible: boolean, now: number, options: ReadOptions<T>) {
      if (found || !visible || !options.blend || options.wait === 0) return options;
      if (this.released) return { ...options, wait: 0 };
      if (now >= readyAt) return options;
      wake ??= setTimeout(() => {
        wake = undefined;
        notify();
      }, readyAt - now);
      return null;
    },
    cancel
  };
}

/* A recent selection can finish, but never retry or reload it to retain it. */
export function keepLoading<T>(held: Entry | undefined, pass: number, now: number): Reading<T> {
  if (held?.running) [held.keptPass, held.keptAt] = [pass, now];
  return (held?.reading as Reading<T> | undefined) ?? LOADING;
}

/** Grace against trimming, ms. Hidden answers still yield to memory pressure. */
const KEEP_MS = 30_000;

/** Cancel unused loads. Trim completed answers oldest first, charging at least one slot for every entry. */
export function trimInactive(
  { entries, max, weight }: Kind,
  draw: { at: number; pass: number; now: number },
  needed: (entry: Entry) => boolean,
  remove: (key: string) => void
): void {
  const cost = ({ reading }: Entry) => (weight && reading.state === 'ready' ? Math.max(1, weight(reading.value)) : 1);
  let used = 0;
  if (weight) for (const entry of entries.values()) used += cost(entry);
  for (const [key, entry] of [...entries]) {
    if (needed(entry) || entry.keptPass === draw.pass) continue;
    const over = (weight ? used : entries.size) > max;
    const trim = over && entry.besideAt !== draw.at && draw.now - entry.keptAt >= KEEP_MS;
    if (entry.running === null && !trim) continue;
    if (weight) used -= cost(entry);
    remove(key);
  }
}
/** A complete answer that was loaded ahead. */
export const wasAhead = (entry: Entry): boolean =>
  entry.keptPass !== -1 && !entry.running && entry.reading.state === 'ready';
/** Take over the pending load in place. Its live visibility check also governs reclamation on a capacity miss. */
function inFront(held: Entry, keepAt?: number): void {
  if (held.running && held.isAhead) {
    held.isAhead = false;
    for (const promote of held.promotions ?? []) promote();
    delete held.promotions;
  }
  if (held.running || held.failures || held.reading.state !== 'ready') held.keptAt = -Infinity;
  else if (keepAt !== undefined && !held.reading.rest) held.keptAt = keepAt;
}
/** Renew the answer for this draw. Only a visible read takes it over from look-ahead. */
export function recordRead<T>(
  held: Entry | undefined,
  load: Load<T>,
  options: ReadOptions<T>,
  now: number,
  pass: number | null,
  visible: boolean
): Entry {
  if (held && visible) inFront(held, options.keepOnRead ? now : undefined);
  const entry: Entry = Object.assign(held ?? unread(), {
    load: load as Load<unknown>,
    options: options as ReadOptions<unknown>
  });
  if (pass !== null) [entry.keptAt, entry.keptPass] = [now, pass];
  else if (visible) [entry.lastRead, entry.keptPass] = [now, -1];
  return entry;
}

/** An unsent attempt can be repeated. Only the current transports should wake on selection. */
export function promotionFor(entry: Entry) {
  delete entry.promotions;
  return (promote: () => void) => {
    if (!entry.isAhead) promote();
    else (entry.promotions ??= []).push(promote);
  };
}

/** What shows while a load runs. A failure is shown as that of the new load only on the screen, for a load of the screen. */
export function beginLoad(entry: Entry, isAhead: boolean): void {
  if ((entry.isAhead || isAhead) && entry.failures) {
    entry.failures = 0;
    if (entry.reading.state !== 'ready') entry.reading = LOADING;
  }
  if (!entry.failures && entry.reading.state === 'ready') entry.reading = ready(entry.reading.value, LOADING);
  entry.isAhead = isAhead;
}
