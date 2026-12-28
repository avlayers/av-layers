/** Pure XC tile decoding, bilinear interpolation, and per-longitude 15° solar-day framing. */
import type { PinnedBuild, PreparationLease } from '@av/client';
import { normalizeLon, withinGeographicBounds } from '@av/contracts/geometry';
import {
  decodeXcBearing,
  decodeXcKm,
  XC_CELL_COVERED,
  XC_CELL_LAND,
  XC_FRAME_DAYLIGHT,
  XC_FRAME_HAZARD,
  XC_FRAME_UNAVAILABLE,
  type XcTile
} from '@av/contracts/xc-file';
import { clamp, DAY_MS, HOUR_MS } from '@av/sky/math';
import type { XcOptions } from '../../feed.ts';

const XC_MIN_KM = 10;
/** 03:00 local solar day rollover, matching `packages/xc/src/solar-day.ts`. */
const SOLAR_ROLLOVER_MS = 3 * HOUR_MS;

interface SolarDay {
  readonly active: Int32Array;
  readonly covered: boolean;
}
export interface PreparedTile {
  readonly tile: XcTile;
  readonly lease: PreparationLease;
  readonly frameSet: ReadonlySet<string>;
  readonly frameToActive: ReadonlyMap<string, number>;
  readonly frameValidMs: Float64Array;
  readonly allFrameValidMs: Float64Array;
  readonly detailSet: ReadonlySet<number>;
  /** Per-15°-solar-zone active frame indices (covers all 25 zones -12..+12 without thrash), cleared when `dayHour` changes. */
  dayHour: number;
  readonly dayByZone: Map<number, SolarDay>;
}

export function tileBytes(tile: XcTile): number {
  const planes = tile.dirCodes ? 3 : 2;
  return tile.cellFlags.byteLength + tile.frameFlags.byteLength * (1 + tile.polars.length * planes) + 1024;
}

export function prepareTile(tile: XcTile, build: PinnedBuild, lease: PreparationLease): PreparedTile {
  const frameToActive = new Map(
    tile.activeFrames.flatMap((f, a) => (tile.frames[f] !== undefined ? [[tile.frames[f]!, a] as const] : []))
  );
  const msById = new Map(build.manifest.frames.map(f => [f.id, Date.parse(f.validTime)]));
  const frameValidMs = Float64Array.from(tile.activeFrames, f => msById.get(tile.frames[f]!) ?? 0);
  const allFrameValidMs = Float64Array.from(tile.frames, id => msById.get(id) ?? 0);
  return {
    tile,
    lease,
    frameSet: new Set(tile.frames),
    frameToActive,
    frameValidMs,
    allFrameValidMs,
    detailSet: new Set(tile.detailTiles ?? []),
    dayHour: NaN,
    dayByZone: new Map()
  };
}

/** 03:00 local solar day window `[startMs, endMs)` for `lonDeg` at `refMs`. */
function localSolarDayWindow(lonDeg: number, refMs: number): readonly [number, number] {
  const offsetMs = (lonDeg / 15) * HOUR_MS;
  const day = Math.floor((refMs + offsetMs - SOLAR_ROLLOVER_MS) / DAY_MS);
  const startMs = day * DAY_MS - offsetMs + SOLAR_ROLLOVER_MS;
  return [startMs, startMs + DAY_MS];
}

function hasFrameInWindow(times: Float64Array, startMs: number, endMs: number): boolean {
  for (let f = 0; f < times.length; f++) {
    const ms = times[f]!;
    if (ms >= startMs && ms < endMs) return true;
  }
  return false;
}

function solarDayIndices(prep: PreparedTile, lonDeg: number, refMs: number): SolarDay {
  const hour = Math.floor(refMs / HOUR_MS);
  if (prep.dayHour !== hour) {
    prep.dayHour = hour;
    prep.dayByZone.clear();
  }
  const zone = Math.round(lonDeg / 15);
  let day = prep.dayByZone.get(zone);
  if (!day) {
    const [startMs, endMs] = localSolarDayWindow(zone * 15, refMs);
    const list: number[] = [];
    for (let a = 0; a < prep.frameValidMs.length; a++) {
      const ms = prep.frameValidMs[a]!;
      if (ms >= startMs && ms < endMs) list.push(a);
    }
    /* Without active daylight frames, require coverage at/after solar midday (12:00+) so pre-dawn truncated horizons hatch as no-data while polar night stays valid. */
    const covered = list.length > 0 || hasFrameInWindow(prep.allFrameValidMs, startMs + 9 * HOUR_MS, endMs);
    day = { active: Int32Array.from(list), covered };
    prep.dayByZone.set(zone, day);
  }
  return day;
}

export interface Sampled {
  status: 'valid' | 'water' | 'hazard' | 'unavailable' | 'outside';
  km: number;
  bearingDeg: number | null;
  peakMs: number | null;
}

interface GridCell {
  readonly c0: number;
  readonly c1: number;
  readonly r0: number;
  readonly r1: number;
  readonly tx: number;
  readonly ty: number;
  readonly near: number;
}

function locateCell(tile: XcTile, lat: number, lon: number): GridCell {
  const [west, south, east, north] = tile.bounds;
  const { columns, rows } = tile;
  const lonSpan = east >= west ? east - west : 360 - west + east;
  const relLon = lon - west + (east < west && lon < west ? 360 : 0);
  const fx = lonSpan > 0 ? clamp((relLon / lonSpan) * (columns - 1), 0, columns - 1) : 0;
  const fy = north > south ? clamp(((north - lat) / (north - south)) * (rows - 1), 0, rows - 1) : 0;
  const c0 = fx | 0;
  const r0 = fy | 0;
  const tx = fx - c0;
  const ty = fy - r0;
  const c1 = Math.min(columns - 1, c0 + 1);
  const r1 = Math.min(rows - 1, r0 + 1);
  return { c0, c1, r0, r1, tx, ty, near: (ty < 0.5 ? r0 : r1) * columns + (tx < 0.5 ? c0 : c1) };
}

/** Zero-allocation scalar hour evaluator: `>= 0` valid km, `-1` night, `-2` unavailable, `-3` hazard. */
function sampleTileHourKm(tile: XcTile, codes: Uint8Array, aIdx: number, g: GridCell): number {
  const { columns, rows, cellFlags, frameFlags } = tile;
  const aOff = aIdx * columns * rows;
  const nf = frameFlags[aOff + g.near]!;
  if ((nf & XC_FRAME_DAYLIGHT) === 0) return -1;
  if (nf & XC_FRAME_UNAVAILABLE) return -2;
  if (nf & XC_FRAME_HAZARD) return -3;

  let wSum = 0;
  let wTot = 0;
  const acc = (ci: number, w: number) => {
    if (w <= 0) return;
    const cf = cellFlags[ci]!;
    if ((cf & XC_CELL_COVERED) === 0) return;
    const ff = frameFlags[aOff + ci]!;
    if (ff & XC_FRAME_UNAVAILABLE) return;
    wTot += w;
    if ((cf & XC_CELL_LAND) !== 0 && (ff & XC_FRAME_HAZARD) === 0 && (ff & XC_FRAME_DAYLIGHT) !== 0) {
      wSum += w * decodeXcKm(codes[aOff + ci]!);
    }
  };
  acc(g.r0 * columns + g.c0, (1 - g.tx) * (1 - g.ty));
  acc(g.r0 * columns + g.c1, g.tx * (1 - g.ty));
  acc(g.r1 * columns + g.c0, (1 - g.tx) * g.ty);
  acc(g.r1 * columns + g.c1, g.tx * g.ty);
  return wTot <= 0 ? -2 : wSum / wTot;
}

interface EvalContext {
  readonly frameId: string;
  readonly refMs: number;
  readonly options: XcOptions;
  readonly needMeta: boolean;
}

function evalDay(
  prep: PreparedTile,
  codes: Uint8Array,
  dirPlane: Uint8Array | undefined,
  g: GridCell,
  ctx: { readonly lon: number; readonly refMs: number; readonly needMeta: boolean; readonly out: Sampled }
): Sampled {
  const { tile, frameValidMs } = prep;
  const { out } = ctx;
  const { active: dayIdx, covered } = solarDayIndices(prep, ctx.lon, ctx.refMs);
  if (!covered) {
    out.status = 'unavailable';
    return out;
  }
  let validCnt = 0;
  let hazCnt = 0;
  let unavCnt = 0;
  let bestKm = -1;
  let bestAIdx = -1;
  for (let k = 0; k < dayIdx.length; k++) {
    const aIdx = dayIdx[k]!;
    const v = sampleTileHourKm(tile, codes, aIdx, g);
    if (v === -3) hazCnt++;
    else if (v === -2) unavCnt++;
    else if (v >= 0) {
      validCnt++;
      if (v > bestKm) {
        bestKm = v;
        bestAIdx = aIdx;
      }
    }
  }
  if (bestKm < XC_MIN_KM && (hazCnt > 0 || unavCnt > 0)) {
    out.status = hazCnt > 0 ? 'hazard' : 'unavailable';
    return out;
  }
  if (validCnt === 0 || (unavCnt > 0 && unavCnt >= validCnt)) {
    if (unavCnt > 0) out.status = 'unavailable';
    else if (hazCnt > 0) out.status = 'hazard';
    else out.status = 'valid';
    return out;
  }
  out.status = 'valid';
  out.km = Math.max(0, bestKm);
  if (ctx.needMeta && bestAIdx >= 0) {
    out.bearingDeg = dirPlane ? decodeXcBearing(dirPlane[bestAIdx * tile.columns * tile.rows + g.near]!) : null;
    out.peakMs = bestKm > 0 ? frameValidMs[bestAIdx]! : null;
  }
  return out;
}

export function evalTileAt(prep: PreparedTile, lat: number, rawLon: number, ctx: EvalContext, out: Sampled): Sampled {
  out.km = 0;
  out.bearingDeg = null;
  out.peakMs = null;
  const lon = normalizeLon(rawLon);
  const { tile, frameToActive } = prep;
  if (!withinGeographicBounds(lat, lon, tile.bounds)) {
    out.status = 'outside';
    return out;
  }
  const g = locateCell(tile, lat, lon);
  const cf = tile.cellFlags[g.near]!;
  if ((cf & XC_CELL_COVERED) === 0) {
    out.status = 'outside';
    return out;
  }
  if ((cf & XC_CELL_LAND) === 0) {
    out.status = 'water';
    return out;
  }
  const pIdx = tile.polars.indexOf(ctx.options.polar);
  if (pIdx < 0) {
    out.status = 'unavailable';
    return out;
  }
  const codes = ctx.options.shape === 'triangle' ? tile.closedCodes[pIdx]! : tile.openCodes[pIdx]!;
  const dirPlane = ctx.needMeta ? tile.dirCodes?.[pIdx] : undefined;

  if (ctx.options.window === 'day')
    return evalDay(prep, codes, dirPlane, g, { lon, refMs: ctx.refMs, needMeta: ctx.needMeta, out });

  const aIdx = frameToActive.get(ctx.frameId);
  if (aIdx === undefined) {
    out.status = prep.frameSet.has(ctx.frameId) ? 'valid' : 'unavailable';
    return out;
  }
  const v = sampleTileHourKm(tile, codes, aIdx, g);
  if (v === -2) out.status = 'unavailable';
  else if (v === -3) out.status = 'hazard';
  else out.status = 'valid';
  if (v >= 0) {
    out.km = v;
    if (dirPlane) out.bearingDeg = decodeXcBearing(dirPlane[aIdx * tile.columns * tile.rows + g.near]!);
  }
  return out;
}
