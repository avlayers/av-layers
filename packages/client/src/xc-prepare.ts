/** Per-tile admission, frame lookup and daylight correction. Sampling a prepared tile is independent of transport. */
import { normalizeLon } from '@av/contracts/geometry';
import { xcDayIndex, zoneDayWindow, type XcDay } from '@av/contracts/xc-day';
import { XC_FRAME_DAYLIGHT, XC_FRAME_HAZARD, type XcTile } from '@av/contracts/xc-file';
import { solarPosition } from '@av/solar';
import type { PinnedBuild } from './client-types.ts';

export const xcTileCharge = (bodyBytes: number): number => bodyBytes + 1024;
export const spanLon = (w: number, e: number) => e >= w ? e - w : 360 - w + e;

export interface XcDayWindow {
  readonly startMs: number;
  readonly endMs: number;
  readonly active: readonly number[];
}

export interface Sample {
  status: 'valid' | 'water' | 'hazard' | 'unavailable' | 'outside';
  km: number;
  bearingDeg: number | null;
  peakMs: number | null;
  night: boolean;
}

export interface PreparedXcTile {
  readonly tile: XcTile;
  /** Active frame index, -1 for a known inactive hour, absent outside tile coverage. */
  readonly byFrame: ReadonlyMap<string, number>;
  readonly validMs: Float64Array;
  readonly allFrameValidMs: Float64Array;
  /** The day `dayByZone` holds. */
  day: XcDay | null;
  readonly dayByZone: Map<number, XcDayWindow | null>;
  readonly bytes: number;
  readonly point: Sample;
}

export function xcTileBytes(tile: XcTile): number {
  return xcTileCharge(tile.cellFlags.byteLength + tile.frameFlags.byteLength * (1 + tile.polars.length * (tile.dirCodes ? 3 : 2)));
}

/** Takes ownership of the tile and corrects legacy night flags once, before sampling. */
export function prepareXcTile(tile: XcTile, build: PinnedBuild): PreparedXcTile {
  const msById = new Map(build.manifest.frames.map(f => [f.id, Date.parse(f.validTime)]));
  const byFrame = new Map<string, number>(), validMs = new Float64Array(tile.activeFrames.length).fill(NaN);
  for (const id of tile.frames) if (Number.isFinite(msById.get(id))) byFrame.set(id, -1);
  const [w, s, e, n] = tile.bounds, { columns, rows, frameFlags } = tile, cells = columns * rows;
  const dLon = spanLon(w, e) / (columns - 1), dLat = (n - s) / (rows - 1);
  tile.activeFrames.forEach((f, a) => {
    const id = tile.frames[f]!, ms = msById.get(id);
    if (!Number.isFinite(ms)) return;
    byFrame.set(id, a);
    validMs[a] = ms!;
    // Strip stale night hazards once at tile load so paints run zero trig per pixel.
    for (let i = 0, aOff = a * cells; i < cells; i++) {
      const ff = frameFlags[aOff + i]!;
      if (
        (ff & (XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD)) === (XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD)
        && !solarPosition(n - ((i / columns) | 0) * dLat, w + (i % columns) * dLon, ms!).isDaylight
      ) {
        frameFlags[aOff + i] = ff & ~XC_FRAME_DAYLIGHT;
      }
    }
  });
  const allFrameValidMs = Float64Array.from(
    build.manifest.frames.filter(f => byFrame.has(f.id)),
    f => msById.get(f.id)!
  );
  return {
    tile,
    byFrame,
    validMs,
    allFrameValidMs,
    day: null,
    dayByZone: new Map(),
    bytes: xcTileBytes(tile),
    point: { status: 'outside', km: 0, bearingDeg: null, peakMs: null, night: false }
  };
}

/** Day peak over active frames in [startMs, endMs). Prepare once per tile and day. */
export function xcDay(prep: PreparedXcTile, startMs: number, endMs: number): XcDayWindow {
  const active: number[] = [];
  prep.validMs.forEach((ms, a) => {
    if (ms >= startMs && ms < endMs) active.push(a);
  });
  return { startMs, endMs, active };
}

/**
 * Active frame indices of the 15° solar day at `lonDeg`; `undefined` when afternoon coverage is absent.
 * Pass one `day` object for a whole paint: another object clears the cache.
 */
export function solarDayIndices(prep: PreparedXcTile, lonDeg: number, day: XcDay): XcDayWindow | undefined {
  if (prep.day !== day) {
    prep.day = day;
    prep.dayByZone.clear();
  }
  const normLon = lonDeg < -180 || lonDeg > 180 ? normalizeLon(lonDeg) : lonDeg;
  const zone = Math.round(normLon / 15);
  let window = prep.dayByZone.get(zone);
  if (window === undefined) {
    const { startMs, noonMs, endMs } = zoneDayWindow(zone, xcDayIndex(zone, day));
    // A mapped afternoon distinguishes polar night from a truncated morning-only run.
    window = prep.allFrameValidMs.some(ms => ms >= noonMs && ms < endMs) ? xcDay(prep, startMs, endMs) : null;
    prep.dayByZone.set(zone, window);
  }
  return window ?? undefined;
}
