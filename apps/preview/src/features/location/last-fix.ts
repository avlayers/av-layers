import type { StorageLike } from '../navigation/stored-view';

/** The pilot's last position fix, kept across visits so a tap can jump before the device answers. */
export interface Fix {
  readonly lon: number;
  readonly lat: number;
  /** Metres, as the device reported it. */
  readonly accuracy: number;
  /** When the device took it (`GeolocationPosition.timestamp`). */
  readonly atMs: number;
}

const FIX_KEY = 'av.fix.v1';
/** A fix older than this is forgotten; the coarse request accepts a device fix up to this age too. */
export const FIX_TTL_MS = 600_000;
/** How far a pilot may have moved since the fix: road speed. */
const DRIFT_M_PER_MS = 0.025;
const FUTURE_SLACK_MS = 60_000;

export const fixOf = (position: GeolocationPosition): Fix =>
  ({ lon: position.coords.longitude, lat: position.coords.latitude, accuracy: position.coords.accuracy, atMs: position.timestamp });

/** How far from the fix the pilot may now be: its accuracy plus road-speed drift since it was taken. */
export const spreadM = (fix: Fix, nowMs: number): number => fix.accuracy + Math.max(0, nowMs - fix.atMs) * DRIFT_M_PER_MS;

const valid = (fix: Partial<Record<keyof Fix, unknown>>): fix is Fix =>
  typeof fix.lon === 'number' && typeof fix.lat === 'number' && typeof fix.accuracy === 'number' && typeof fix.atMs === 'number'
  && Math.abs(fix.lat) <= 90 && Math.abs(fix.lon) <= 180 && fix.accuracy >= 0 && Number.isFinite(fix.atMs);

export interface FixStore {
  /** The last fix if it is younger than `FIX_TTL_MS`, else null (and an expired one is erased). */
  recent(): Fix | null;
  /** Keeps `fix` unless the held one places the pilot tighter now (`spreadM`). */
  remember(fix: Fix): void;
  forget(): void;
}

export function createFixStore(storage: StorageLike | null, now: () => number = Date.now): FixStore {
  let held: Fix | null = null;
  const read = (): Fix | null => {
    if (held) return held;
    try {
      const stored = JSON.parse(storage?.getItem(FIX_KEY) ?? 'null') as unknown;
      return stored && typeof stored === 'object' && valid(stored) ? held = stored : null;
    } catch { return null; }
  };
  const forget = (): void => {
    held = null;
    try { storage?.removeItem?.(FIX_KEY); } catch { /* blocked storage holds nothing */ }
  };
  const recent = (): Fix | null => {
    const fix = read(), age = fix ? now() - fix.atMs : 0;
    if (fix && (age >= FIX_TTL_MS || age < -FUTURE_SLACK_MS)) forget();
    return fix && age < FIX_TTL_MS && age >= -FUTURE_SLACK_MS ? fix : null;
  };
  return {
    recent,
    remember(fix) {
      if (!valid(fix)) return;
      const old = recent();
      if (old && spreadM(old, now()) < spreadM(fix, now())) return;
      // About 11 m: the jump zoom shows ~100 m a pixel.
      const kept: Fix = { lon: Math.round(fix.lon * 1e4) / 1e4, lat: Math.round(fix.lat * 1e4) / 1e4, accuracy: Math.round(fix.accuracy), atMs: fix.atMs };
      held = kept;
      try { storage?.setItem(FIX_KEY, JSON.stringify(kept)); } catch { /* full or blocked: this visit keeps it in memory */ }
    },
    forget
  };
}
