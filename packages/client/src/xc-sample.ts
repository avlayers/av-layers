/** XC distance at a point on a decoded tile. Callers choose a frame or their own day window. */
import { DAY_MS, HOUR_MS } from '@av/contracts/time';
import { normalizeLon, withinGeographicBounds } from '@av/contracts/geometry';
import { XC_MIN_KM, type XcShapeMode } from '@av/contracts/layers';
import { xcDayIndex, zoneDayWindow, type XcDay } from '@av/contracts/xc-day';
import {
  decodeXcBearing, decodeXcKm, XC_CELL_COVERED, XC_CELL_LAND,
  XC_FRAME_DAYLIGHT, XC_FRAME_HAZARD, XC_FRAME_UNAVAILABLE, type XcTile
} from '@av/contracts/xc-file';
import { solarPosition } from '@av/solar';
import { localMs } from './client-time.ts';
import type { PinnedBuild } from './client-types.ts';

// One daylight hazard suffices on a short or coarsely sampled day.
const SUSTAINED_HAZARD_FRAMES = 2, SHORT_DAY_FRAMES = 2, COARSE_STEP_MS = 3 * HOUR_MS;
const NIGHT = -1, UNAVAILABLE = -2, HAZARD = -3;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const spanLon = (w: number, e: number) => e >= w ? e - w : 360 - w + e;

interface XcDayWindow {
  readonly startMs: number;
  readonly endMs: number;
  readonly active: readonly number[];
}

interface Sample {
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

export const xcTileCharge = (bodyBytes: number): number => bodyBytes + 1024;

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

/** The day of a `YYYY-MM-DD` date on the clock of `timeZone`. */
export const xcDayOf = (date: string, timeZone: string): XcDay =>
  ({ date: Date.parse(date) / DAY_MS, noonMs: localMs(date, 720, timeZone) });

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

/** Cache key across every 15° solar-day zone touched by `[westDeg, eastDeg]` (including global and antimeridian spans). */
export function xcDaySpanKey(westDeg: number, eastDeg: number, day: XcDay): string {
  const hi = eastDeg >= westDeg ? eastDeg : eastDeg + 360;
  const z0 = Math.round(westDeg / 15);
  const z1 = Math.max(z0, Math.min(z0 + 24, Math.round(hi / 15)));
  const indices: number[] = [];
  for (let k = z0; k <= z1; k++) {
    const z = ((((k + 12) % 24) + 24) % 24) - 12;
    indices.push(xcDayIndex(z, day));
  }
  return `d:${z0}:${indices.join()}`;
}

function result(out: Sample, status: Sample['status']): Sample {
  out.status = status;
  return out;
}

/** Returns `>= 0` valid km, `-1` night, `-2` unavailable, `-3` hazard. */
function sampleHourKm(
  cellFlags: Uint8Array,
  frameFlags: Uint8Array,
  codes: Uint8Array,
  aOff: number,
  near: number,
  c0: number,
  c1: number,
  r0Off: number,
  r1Off: number,
  tx: number,
  ty: number
): number {
  const nf = frameFlags[aOff + near]!;
  if ((nf & XC_FRAME_DAYLIGHT) === 0) return NIGHT;
  if (nf & XC_FRAME_UNAVAILABLE) return UNAVAILABLE;
  if (nf & XC_FRAME_HAZARD) return HAZARD;
  let wSum = 0, wTot = 0;
  for (let k = 0; k < 4; k++) {
    const w = (k & 1 ? tx : 1 - tx) * (k & 2 ? ty : 1 - ty);
    if (w <= 0) continue;
    const ci = (k & 2 ? r1Off : r0Off) + (k & 1 ? c1 : c0), cfl = cellFlags[ci]!;
    if ((cfl & XC_CELL_COVERED) === 0) continue;
    const ff = frameFlags[aOff + ci]!;
    if (ff & XC_FRAME_UNAVAILABLE) continue;
    wTot += w;
    if ((cfl & XC_CELL_LAND) && (ff & (XC_FRAME_HAZARD | XC_FRAME_DAYLIGHT)) === XC_FRAME_DAYLIGHT) {
      wSum += w * decodeXcKm(codes[aOff + ci]!);
    }
  }
  return wTot <= 0 ? UNAVAILABLE : wSum / wTot;
}

/** The returned scratch record belongs to this tile until its next sample. */
export function sampleXc(
  prep: PreparedXcTile, lat: number, lon: number, time: number | XcDayWindow | undefined,
  shape: XcShapeMode, pIdx: number, needMeta: boolean
): Sample {
  const out = prep.point;
  out.night = false;
  out.km = 0; out.bearingDeg = null; out.peakMs = null;
  const { tile, validMs } = prep;
  if (lon < -180 || lon > 180) lon = normalizeLon(lon);
  if (!withinGeographicBounds(lat, lon, tile.bounds)) return result(out, 'outside');
  const [west, south, east, north] = tile.bounds;
  const qLon = lon === 180 && west === -180 && east < 180 ? -180 : lon;
  const { columns, rows, cellFlags, frameFlags } = tile, maxC = columns - 1, maxR = rows - 1;
  const lonSpan = spanLon(west, east);
  const fx = lonSpan > 0 ? clamp((spanLon(west, qLon) / lonSpan) * maxC, 0, maxC) : 0;
  const fy = north > south ? clamp(((north - lat) / (north - south)) * maxR, 0, maxR) : 0;
  const c0 = fx | 0, c1 = Math.min(maxC, c0 + 1), tx = fx - c0;
  const r0 = fy | 0, r1 = Math.min(maxR, r0 + 1), ty = fy - r0;
  const near = Math.round(fy) * columns + Math.round(fx);

  const cf = cellFlags[near]!;
  if ((cf & XC_CELL_COVERED) === 0) return result(out, 'outside');
  if ((cf & XC_CELL_LAND) === 0) return result(out, 'water');

  if (pIdx < 0 || time === undefined) return result(out, 'unavailable');
  const codes = shape === 'triangle' ? tile.closedCodes[pIdx]! : tile.openCodes[pIdx]!;
  const dirPlane = needMeta ? tile.dirCodes?.[pIdx] : undefined;
  const cells = columns * rows, r0Off = r0 * columns, r1Off = r1 * columns;

  if (typeof time !== 'number') {
    const dayIdx = time.active;
    let validCnt = 0, hazCnt = 0, unavCnt = 0, bestKm = -1, bestAIdx = -1, stepMs = Infinity, prevMs = NaN;
    for (let k = 0; k < dayIdx.length; k++) {
      const aIdx = dayIdx[k]!, v = sampleHourKm(cellFlags, frameFlags, codes, aIdx * cells, near, c0, c1, r0Off, r1Off, tx, ty);
      if (v === NIGHT) continue;
      const ms = validMs[aIdx]!;
      if (ms > prevMs) stepMs = Math.min(stepMs, ms - prevMs);
      prevMs = ms;
      if (v === HAZARD) hazCnt++;
      else if (v === UNAVAILABLE) unavCnt++;
      else { validCnt++; if (v > bestKm) { bestKm = v; bestAIdx = aIdx; } }
    }
    const sparse = validCnt + hazCnt + unavCnt <= SHORT_DAY_FRAMES || stepMs >= COARSE_STEP_MS;
    if (bestKm < XC_MIN_KM && (hazCnt >= SUSTAINED_HAZARD_FRAMES || (hazCnt > 0 && sparse))) {
      return result(out, 'hazard');
    }
    if (unavCnt > 0 && (bestKm < XC_MIN_KM || unavCnt >= validCnt)) return result(out, 'unavailable');
    out.night = validCnt + hazCnt + unavCnt === 0;
    out.km = Math.max(0, bestKm);
    if (needMeta && bestAIdx >= 0) {
      out.bearingDeg = dirPlane ? decodeXcBearing(dirPlane[bestAIdx * cells + near]!) : null;
      out.peakMs = bestKm > 0 ? validMs[bestAIdx]! : null;
    }
    return result(out, 'valid');
  }

  const aIdx = time;
  if (aIdx < 0) { out.night = true; return result(out, 'valid'); }
  const v = sampleHourKm(cellFlags, frameFlags, codes, aIdx * cells, near, c0, c1, r0Off, r1Off, tx, ty);
  out.night = v === NIGHT;
  if (v >= 0) {
    out.km = v;
    if (dirPlane) out.bearingDeg = decodeXcBearing(dirPlane[aIdx * cells + near]!);
  }
  return result(out, v === UNAVAILABLE ? 'unavailable' : v === HAZARD ? 'hazard' : 'valid');
}
