import { MINUTE_MS } from '@av/contracts/time';
import { EQUATOR_M_PER_DEGREE } from '@av/contracts/geometry';
import { FIX_KEY } from '@av/versions';
import type { StorageLike } from '../navigation/stored-view';

/** The pilot's last known position, kept across visits so a tap jumps before the device answers, as map apps do. */
export interface Fix {
  readonly lon: number;
  readonly lat: number;
  /** Metres, as the device reported it. */
  readonly accuracy: number;
  /** When the device took it (`GeolocationPosition.timestamp`). */
  readonly atMs: number;
}

/** A stored fix expires after 24 h so stale coordinates do not seed Nearby or warm jumps indefinitely. */
export const MAX_FIX_AGE_MS = 24 * 60 * 60 * 1000;
/** A fix this tight lands on screen at the jump zoom; a wider one is a desktop IP fix. */
const ON_SCREEN_M = 10_000;
/** A fix stamped later than this ahead of the clock is a bad device clock. */
const FUTURE_SLACK_MS = MINUTE_MS;

export const fixOf = (position: GeolocationPosition): Fix =>
  ({ lon: position.coords.longitude, lat: position.coords.latitude, accuracy: position.coords.accuracy, atMs: position.timestamp });

export const onScreen = (fix: Fix): boolean => fix.accuracy <= ON_SCREEN_M;

/** The age label's finest step: whole minutes, so anything younger reads `just now`. */
export const JUST_NOW_MS = MINUTE_MS;

/** How old a stored fix is, terse for a status toast (`just now`, `12 min ago`, `3 h ago`). */
export function formatFixAge(fix: Fix, nowMs: number): string {
  const minutes = Math.max(0, (nowMs - fix.atMs) / MINUTE_MS);
  return nowMs - fix.atMs < JUST_NOW_MS ? 'just now' : `${minutes < 60 ? `${Math.floor(minutes)} min` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} d`} ago`;
}

/** Flat-earth metres between two fixes, fine at these spans. */
const metres = (a: Fix, b: Fix): number => EQUATOR_M_PER_DEGREE * Math.hypot(
  ((((a.lon - b.lon) % 360) + 540) % 360 - 180) * Math.cos(b.lat * Math.PI / 180), a.lat - b.lat);
/** Whether `inner` lies within `outer`'s accuracy circle. */
const inside = (inner: Fix, outer: Fix): boolean => metres(inner, outer) <= outer.accuracy;
/** Whether two fixes' accuracy circles do not overlap: the pilot has moved. */
export const apart = (a: Fix, b: Fix): boolean => metres(a, b) > a.accuracy + b.accuracy;

const valid = (fix: Partial<Record<keyof Fix, unknown>>, nowMs: number): fix is Fix =>
  typeof fix.lon === 'number' && typeof fix.lat === 'number' && typeof fix.accuracy === 'number' && typeof fix.atMs === 'number'
  && Math.abs(fix.lat) <= 90 && Math.abs(fix.lon) <= 180 && fix.accuracy >= 0 && Number.isFinite(fix.atMs) && fix.atMs <= nowMs + FUTURE_SLACK_MS;

export interface FixStore {
  last(): Fix | null;
  /** Keeps `fix` unless the held one is newer, as new and tighter, or on screen and inside a wide `fix`. */
  remember(fix: Fix): void;
  forget(): void;
}

export function createFixStore(storage: StorageLike | null, now: () => number = Date.now, maxAgeMs = MAX_FIX_AGE_MS): FixStore {
  let held: Fix | null = null;
  const expired = (fix: Fix, nowMs: number): boolean => nowMs - fix.atMs > maxAgeMs;
  const forget = (): void => {
    held = null;
    try { storage?.removeItem?.(FIX_KEY); } catch { /* blocked storage holds nothing */ }
  };
  const read = (): Fix | null => {
    const nowMs = now();
    if (held) {
      if (expired(held, nowMs)) { forget(); return null; }
      return held;
    }
    try {
      const stored = JSON.parse(storage?.getItem(FIX_KEY) ?? 'null') as unknown;
      if (!stored || typeof stored !== 'object' || !valid(stored, nowMs)) return null;
      if (expired(stored, nowMs)) { forget(); return null; }
      return held = stored;
    } catch { return null; }
  };
  return {
    last: read,
    remember(fix) {
      const nowMs = now();
      if (!valid(fix, nowMs) || expired(fix, nowMs)) return;
      const old = read();
      if (old && (fix.atMs < old.atMs || (fix.atMs === old.atMs && fix.accuracy > old.accuracy) || (onScreen(old) && !onScreen(fix) && inside(old, fix)))) return;
      // About 11 m: the jump zoom shows ~100 m a pixel.
      const kept: Fix = { lon: Math.round(fix.lon * 1e4) / 1e4, lat: Math.round(fix.lat * 1e4) / 1e4, accuracy: Math.round(fix.accuracy), atMs: fix.atMs };
      held = kept;
      try { storage?.setItem(FIX_KEY, JSON.stringify(kept)); } catch { /* full or blocked: this visit keeps it in memory */ }
    },
    forget
  };
}
