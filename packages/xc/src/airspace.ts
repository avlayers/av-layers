/** Decode the published area layer and trace each leg once against the ceilings and danger areas that constrain XC routes. */
import { AIRSPACE_M_PER_DEGREE } from '@av/contracts/geometry';
import { MAX_FLIGHT_LEVEL, MIN_FLIGHT_LEVEL } from '@av/contracts/route-limits';
import {
  AIRSPACE_KINDS, ceilingHighM, floorLowM, limitMetres, nzLegacy, parseLimitKey, tileKey as airspaceTileKey,
  TILE_EXTENT as EXTENT, TILE_ZOOM as AIRSPACE_TILE_ZOOM
} from '@av/contracts/airspace';

export { AIRSPACE_TILE_ZOOM };
const TILES = 1 << AIRSPACE_TILE_ZOOM, BUF_M = 30, RAD = Math.PI / 180;

type ZoneKind = 'nogo' | 'ctl' | 'free' | 'danger';

interface ParsedLimit { readonly mode: 0 | 1 | 2 | 3; readonly m: number; readonly fl?: number; }
/** A closed ring, and on a long one the box of every 16 edges (`x0, y0, x1, y1`), so that a test reads only the edges near it. */
interface AirspaceRing { readonly pts: Int32Array; readonly boxes: Int32Array; }
interface AirspacePoly {
  readonly kind: ZoneKind;
  readonly floor: ParsedLimit;
  readonly ceil: ParsedLimit;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly rings: readonly AirspaceRing[];
}

export interface DecodedAirspaceTile {
  readonly polys: readonly AirspacePoly[];
  readonly offsets: Uint32Array;
  readonly indices: Uint16Array | Uint32Array;
}
type BlockingAirspace =
  | { readonly kind: 'surface' }
  | { readonly kind: 'ceiling'; readonly flightLevel: number }
  | { readonly kind: 'ceiling'; readonly floorM: number; readonly datum: 'MSL' | 'AGL' };

/** The airspace along one leg. `t0` and `t1` are shares of the leg, 0 to 1. */
export interface LegAirspace {
  /** Where a limit, a danger area or a gliding sector first begins or ends in `t0..t1`, else `Infinity`. */
  edgeIn(t0: number, t1: number): number;
  /** SFC and AGL floors count from `lowGroundM`, the lowest ground in reach (#1987); all else from `groundM`. */
  maxAltitudeM(t0: number, t1: number, groundM: number, lowGroundM?: number): number;
  touchesDanger(t0: number, t1: number, groundM: number, altLoM: number, altHiM: number): boolean;
}

export interface XcAirspaceIndex {
  readonly empty?: boolean;
  /** SFC and AGL floors count from `lowGroundM`, the lowest ground in reach (#1987); all else from `groundM`. */
  maxAltitudeM(lat: number, lon: number, groundM: number, lowGroundM?: number): number;
  readonly blockingCeiling: (lat: number, lon: number, groundM: number, lowGroundM?: number) => BlockingAirspace | null;
  readonly hasFreeCarveout: (lat: number, lon: number, groundM: number, lowGroundM?: number) => boolean;
  readonly traceLeg: (lat0: number, lon0: number, lat1: number, lon1: number) => LegAirspace;
  readonly touchesDanger: (lat: number, lon: number, groundM: number, altM: number, altHiM?: number) => boolean;
}

function worldTile(lat: number, lon: number) {
  const cLat = Math.max(-85.05, Math.min(85.05, lat)), s = Math.sin(cLat * RAD);
  const wLon = ((((lon + 180) % 360) + 360) % 360) - 180;
  return { fx: ((wLon + 180) / 360) * TILES, fy: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILES };
}

export function airspaceTilesForBox(minLat: number, maxLat: number, minLon: number, maxLon: number) {
  const nw = worldTile(Math.min(85, maxLat), -180), se = worldTile(Math.max(-85, minLat), 179.9999);
  const y0 = Math.max(0, Math.floor(Math.min(nw.fy, se.fy))), y1 = Math.min(TILES - 1, Math.floor(Math.max(nw.fy, se.fy)));
  const wrap = maxLon - minLon >= 360;
  const x0 = wrap ? 0 : Math.floor(((minLon + 180) / 360) * TILES), x1 = wrap ? TILES - 1 : Math.floor(((maxLon + 180) / 360) * TILES);
  const out: { x: number; y: number; key: number }[] = [], seen = new Set<number>();
  for (let gx = x0; gx <= x1; gx++) {
    const x = ((gx % TILES) + TILES) % TILES;
    for (let y = y0; y <= y1; y++) {
      const key = airspaceTileKey(x, y);
      if (!seen.has(key)) { seen.add(key); out.push({ x, y, key }); }
    }
  }
  return out;
}

/** Include rounded grid centres and the launch. Window longitudes are unwrapped around the launch. */
export function airspaceTilesAround(lat: number, lon: number, radiusM: number, grid?: { lats: Float64Array; lons: Float64Array }) {
  const dLat = radiusM / AIRSPACE_M_PER_DEGREE, dLon = dLat / Math.cos(Math.min(85, Math.abs(lat) + dLat) * RAD);
  let south = lat - dLat, north = lat + dLat, west = lon - dLon, east = lon + dLon;
  if (grid) {
    for (const y of grid.lats) { south = Math.min(south, y); north = Math.max(north, y); }
    for (const x of grid.lons) { west = Math.min(west, x); east = Math.max(east, x); }
  }
  return airspaceTilesForBox(south - 1e-5, north + 1e-5, west - 1e-5, east + 1e-5);
}

/** Keys of every tile present in a published airspace release. */
export function airspaceTileKeys(json: string): Set<number> {
  const keys: unknown = JSON.parse(json);
  if (!Array.isArray(keys) || !keys.length || keys.some(k => !Number.isInteger(k) || k < 0 || k >= TILES * TILES)) {
    throw new Error('Invalid airspace index');
  }
  return new Set(keys);
}

function parseLim(raw: string, isCeil: boolean, free = false): ParsedLimit {
  if (!isCeil && raw === '') return { mode: 0, m: 0 };
  const limit = parseLimitKey(raw, malformed);
  if (limit.u === 'UNL') return isCeil ? { mode: 3, m: Infinity } : malformed();
  if (limit.u === 'FL') {
    // An allowed sector can only grant clearance up to the lower bound of its ceiling.
    return { mode: 1, m: isCeil && !free ? ceilingHighM(limit, 0) : floorLowM(limit), fl: limit.v };
  }
  return limit.v === 0 ? { mode: 0, m: 0 } : { mode: limit.d === 'GND' ? 2 : 1, m: limitMetres(limit) };
}

const evalLim = (lim: ParsedLimit, g: number) => lim.mode === 0 ? g : lim.mode === 2 ? lim.m + g : lim.m;
/** The ground a floor counts from: the lowest for SFC and AGL floors, as the route planner draws them (#1987). */
const floorGround = (lim: ParsedLimit, g: number, low: number) => lim.mode === 0 || lim.mode === 2 ? low : g;
const lowOr = (low: number | undefined, g: number) => low !== undefined && Number.isFinite(low) ? Math.min(low, g) : g;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
function malformed(): never { throw new Error('Invalid airspace tile'); }

/** Values in `pts` that one box covers: 16 edges, each ending at a point of its own. */
const BOX_PTS = 32;
/** One box for every ring of up to 64 edges. Boxes of their own cost memory there and save no time. */
const ANYWHERE = Int32Array.of(-(2 ** 31), -(2 ** 31), 2 ** 31 - 1, 2 ** 31 - 1);
export function airspaceRing(pts: Int32Array): AirspaceRing {
  if (pts.length <= 4 * BOX_PTS) return { pts, boxes: ANYWHERE };
  const n = pts.length, boxes = new Int32Array(Math.ceil(n / BOX_PTS) * 4);
  for (let i = 0, b = 0; i < n; b += 4) {
    const from = i ? i - 2 : n - 2, end = Math.min(n, i + BOX_PTS);
    let x0 = pts[from]!, y0 = pts[from + 1]!, x1 = x0, y1 = y0;
    for (; i < end; i += 2) {
      x0 = Math.min(x0, pts[i]!); x1 = Math.max(x1, pts[i]!);
      y0 = Math.min(y0, pts[i + 1]!); y1 = Math.max(y1, pts[i + 1]!);
    }
    boxes[b] = x0; boxes[b + 1] = y0; boxes[b + 2] = x1; boxes[b + 3] = y1;
  }
  return { pts, boxes };
}

/** Minimal protobuf wire reader for Mapbox Vector Tile v2 `area` polygons. */
export function decodeAirspaceMvtTile(bytes: Uint8Array): DecodedAirspaceTile {
  const len = bytes.byteLength;
  let pos = 0;
  const varint = (): number => {
    let lo = 0, sh = 0;
    while (pos < len && sh < 28) {
      const b = bytes[pos++]!; lo |= (b & 0x7f) << sh;
      if ((b & 0x80) === 0) return lo >>> 0;
      sh += 7;
    }
    let res = lo >>> 0, mult = 268435456;
    while (pos < len && mult <= 2 ** 63) {
      const b = bytes[pos++]!; res += (b & 0x7f) * mult;
      if ((b & 0x80) === 0) return res;
      mult *= 128;
    }
    return malformed();
  };
  const blockEnd = (limit: number) => {
    const n = varint();
    if (pos + n > limit) malformed();
    return pos + n;
  };
  const skip = (w: number) => {
    if (w === 0) varint();
    else if (w === 1) pos += 8;
    else if (w === 2) pos = blockEnd(len);
    else if (w === 5) pos += 4;
    else malformed();
  };
  const str = () => { const end = blockEnd(len), s = utf8.decode(bytes.subarray(pos, end)); pos = end; return s; };
  let layers = 0;
  const polys: AirspacePoly[] = [];

  const readVal = (end: number): string | number | boolean => {
    let out: string | number | boolean = '';
    while (pos < end) {
      const t = varint(), f = t >>> 3, w = t & 7;
      if (f === 1 && w === 2) out = str();
      else if ((f === 4 || f === 5) && w === 0) out = varint();
      else if (f === 6 && w === 0) { const n = varint(); out = (n >>> 1) ^ -(n & 1); }
      else if (f === 3 && w === 1 && pos + 8 <= len) { out = new DataView(bytes.buffer, bytes.byteOffset + pos, 8).getFloat64(0, true); pos += 8; }
      else if (f === 2 && w === 5 && pos + 4 <= len) { out = new DataView(bytes.buffer, bytes.byteOffset + pos, 4).getFloat32(0, true); pos += 4; }
      else if (f === 7 && w === 0) out = varint() !== 0;
      else skip(w);
    }
    if (pos !== end) malformed();
    return out;
  };

  const readLayer = (end: number) => {
    let name = '', ext = 4096;
    const feats: [number, number][] = [], keys: string[] = [], vals: (string | number | boolean)[] = [];
    while (pos < end) {
      const t = varint(), f = t >>> 3, w = t & 7;
      if (f === 1 && w === 2) name = str();
      else if (f === 2 && w === 2) { const to = blockEnd(end); feats.push([pos, to]); pos = to; }
      else if (f === 3 && w === 2) keys.push(str());
      else if (f === 4 && w === 2) vals.push(readVal(blockEnd(end)));
      else if (f === 5 && w === 0) ext = varint();
      else skip(w);
    }
    if (pos !== end || !ext || !feats.length || (name !== 'area' && name !== 'label')) malformed();
    layers++;
    if (name === 'label') return;
    const sc = ext === EXTENT ? 1 : EXTENT / ext;
    for (const [f0, f1] of feats) {
      pos = f0;
      let gt = 0, ts0 = 0, ts1 = 0, gs0 = 0, gs1 = 0;
      while (pos < f1) {
        const t = varint(), f = t >>> 3, w = t & 7;
        if (f === 2 && w === 2) { ts1 = blockEnd(f1); ts0 = pos; pos = ts1; }
        else if (f === 3 && w === 0) gt = varint();
        else if (f === 4 && w === 2) { gs1 = blockEnd(f1); gs0 = pos; pos = gs1; }
        else skip(w);
      }
      if (pos !== f1 || gt !== 3 || gs0 === gs1 || ts0 === ts1) malformed();
      let k = '', c = '', n = '', short = '', fStr: string | undefined, tStr = '';
      pos = ts0;
      while (pos < ts1) {
        const key = keys[varint()], value = vals[varint()];
        if (key === undefined || value === undefined) malformed();
        const val = String(value);
        if (key === 'k') k = val; else if (key === 'c') c = val; else if (key === 'n') n = val; else if (key === 's') short = val;
        else if (key === 'f') fStr = val; else if (key === 't') tStr = val;
      }
      if (pos !== ts1 || fStr === undefined || !AIRSPACE_KINDS.some(kind => kind === k) || !n) malformed();
      if (k === 'ctl' && nzLegacy(n, c)) continue;
      const floor = parseLim(fStr, false), ceil = parseLim(tStr, true, k === 'notice');
      if (floor.mode === 0 && ceil.mode === 0) malformed();
      const kind: ZoneKind | null = k === 'nogo' ? 'nogo'
        : k === 'danger' ? 'danger'
        : k === 'ctl' ? (!((c === 'F' || c === 'G') && ceil.mode === 3) ? 'ctl' : null)
        : (k === 'notice' && fStr && floor.mode === 0 && ceil.mode !== 3 && !/\bMATZ\b/i.test(n) && !/\bMATZ\b/i.test(short) ? 'free' : null);
      if (!kind) continue;

      pos = gs0;
      const rings: AirspaceRing[] = [];
      let cur: number[] = [], cx = 0, cy = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const flush = () => { if (cur.length >= 6) rings.push(airspaceRing(Int32Array.from(cur))); cur = []; };
      while (pos < gs1) {
        const ci = varint(), cmd = ci & 7, cnt = ci >>> 3;
        if (cmd === 1 || cmd === 2) {
          if ((cmd === 1 ? cnt !== 1 || cur.length : !cur.length || !cnt) || cnt * 2 > gs1 - pos) malformed();
          for (let i = 0; i < cnt; i++) {
            const dx = varint(), dy = varint();
            if (dx > 0xffffffff || dy > 0xffffffff) malformed();
            cx += (dx >>> 1) ^ -(dx & 1); cy += (dy >>> 1) ^ -(dy & 1);
            const sx = Math.round(cx * sc), sy = Math.round(cy * sc);
            if ((sx | 0) !== sx || (sy | 0) !== sy) malformed();
            if (sx < x0) x0 = sx; if (sx > x1) x1 = sx;
            if (sy < y0) y0 = sy; if (sy > y1) y1 = sy;
            cur.push(sx, sy);
          }
        } else if (cmd === 7 && cnt === 1 && cur.length >= 6) flush();
        else malformed();
      }
      if (pos !== gs1 || cur.length || !rings.length) malformed();
      polys.push({ kind, floor, ceil, x0, y0, x1, y1, rings });
    }
    pos = end;
  };

  while (pos < len) {
    const t = varint();
    if ((t >>> 3) === 3 && (t & 7) === 2) readLayer(blockEnd(len));
    else skip(t & 7);
  }
  if (!layers || pos !== len) malformed();
  const offsets = new Uint32Array(257);
  let indices: Uint16Array | Uint32Array = new Uint16Array(0);
  for (let pass = 0; pass < 2; pass++) {
    if (pass) {
      for (let b = 1; b < 257; b++) offsets[b]! += offsets[b - 1]!;
      indices = polys.length > 0xffff ? new Uint32Array(offsets[256]!) : new Uint16Array(offsets[256]!);
    }
    const cur = pass ? offsets.slice(0, 256) : offsets;
    for (let i = 0; i < polys.length; i++) {
      const p = polys[i]!;
      for (let y = Math.max(0, p.y0 >> 9), y1 = Math.min(15, p.y1 >> 9); y <= y1; y++) {
        for (let x = Math.max(0, p.x0 >> 9), x1 = Math.min(15, p.x1 >> 9); x <= x1; x++) {
          const b = y * 16 + x;
          if (pass) indices[cur[b]!++] = i;
          else offsets[b + 1]!++;
        }
      }
    }
  }
  return { polys, offsets, indices };
}

function containsPt(p: AirspacePoly, px: number, py: number): boolean {
  if (px < p.x0 || py < p.y0 || px > p.x1 || py > p.y1) return false;
  let inside = false;
  for (const { pts, boxes } of p.rings) {
    for (let b = 0, n = pts.length; b < boxes.length; b += 4) {
      // Only an edge that spans `py` to the right of the point counts. The extra unit is for rounding.
      if (boxes[b + 1]! > py || boxes[b + 3]! <= py || boxes[b + 2]! + 1 < px) continue;
      for (let i = b * (BOX_PTS / 4), end = b + 4 < boxes.length ? i + BOX_PTS : n, j = i ? i - 2 : n - 2; i < end; j = i, i += 2) {
        const ax = pts[i]!, ay = pts[i + 1]!, bx = pts[j]!, by = pts[j + 1]!;
        if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
      }
    }
  }
  return inside;
}

let clipT0 = 0, clipT1 = 1;
function clipSeg(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): boolean {
  const dx = bx - ax, dy = by - ay;
  let t0 = 0, t1 = 1;
  if (dx === 0) { if (ax < x0 || ax > x1) return false; }
  else {
    const a = (x0 - ax) / dx, b = (x1 - ax) / dx;
    const lo = a < b ? a : b, hi = a < b ? b : a;
    if (lo > t0) t0 = lo;
    if (hi < t1) t1 = hi;
    if (t0 > t1) return false;
  }
  if (dy === 0) { if (ay < y0 || ay > y1) return false; }
  else {
    const a = (y0 - ay) / dy, b = (y1 - ay) / dy;
    const lo = a < b ? a : b, hi = a < b ? b : a;
    if (lo > t0) t0 = lo;
    if (hi < t1) t1 = hi;
    if (t0 > t1) return false;
  }
  clipT0 = t0; clipT1 = t1;
  return true;
}

/** Counts a segment that ends within float error of the other's line. A cut too many is harmless; a missed one hides the rest of a zone. */
function segsIntersect(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  if (Math.max(ax, bx) < Math.min(cx, dx) || Math.min(ax, bx) > Math.max(cx, dx)
    || Math.max(ay, by) < Math.min(cy, dy) || Math.min(ay, by) > Math.max(cy, dy)) return false;
  const abx = bx - ax, aby = by - ay;
  const d1 = abx * (cy - ay) - aby * (cx - ax), d2 = abx * (dy - ay) - aby * (dx - ax), e1 = 1e-6 * (Math.abs(abx) + Math.abs(aby));
  if ((d1 > e1 && d2 > e1) || (d1 < -e1 && d2 < -e1)) return false;
  const cdx = dx - cx, cdy = dy - cy;
  const d3 = cdx * (ay - cy) - cdy * (ax - cx), d4 = cdx * (by - cy) - cdy * (bx - cx), e2 = 1e-6 * (Math.abs(cdx) + Math.abs(cdy));
  return !((d3 > e2 && d4 > e2) || (d3 < -e2 && d4 < -e2));
}

function pushSegPolyTs(p: AirspacePoly, ax: number, ay: number, bx: number, by: number, out: number[]): void {
  const sdx = bx - ax, sdy = by - ay, x0 = Math.min(ax, bx), x1 = Math.max(ax, bx), y0 = Math.min(ay, by), y1 = Math.max(ay, by);
  for (const { pts, boxes } of p.rings) {
    for (let b = 0, n = pts.length; b < boxes.length; b += 4) {
      if (x1 < boxes[b]! || y1 < boxes[b + 1]! || x0 > boxes[b + 2]! || y0 > boxes[b + 3]!) continue;
      for (let i = b * (BOX_PTS / 4), end = b + 4 < boxes.length ? i + BOX_PTS : n, j = i ? i - 2 : n - 2; i < end; j = i, i += 2) {
        const cx = pts[i]!, cy = pts[i + 1]!, dx = pts[j]!, dy = pts[j + 1]!;
        if (!segsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) continue;
        const rdx = dx - cx, rdy = dy - cy, den = sdx * rdy - sdy * rdx;
        if (Math.abs(den) > 1e-9) {
          // Held to the edge: a near-parallel edge meets the leg's line far away.
          const u = Math.max(0, Math.min(1, ((cx - ax) * sdy - (cy - ay) * sdx) / den));
          out.push(Math.max(0, Math.min(1, ((cx + rdx * u - ax) * sdx + (cy + rdy * u - ay) * sdy) / (sdx * sdx + sdy * sdy))));
        } else if (Math.abs(sdx) >= Math.abs(sdy) && Math.abs(sdx) > 1e-9) {
          out.push(Math.max(0, Math.min(1, (cx - ax) / sdx)), Math.max(0, Math.min(1, (dx - ax) / sdx)));
        } else if (Math.abs(sdy) > 1e-9) {
          out.push(Math.max(0, Math.min(1, (cy - ay) / sdy)), Math.max(0, Math.min(1, (dy - ay) / sdy)));
        } else {
          out.push(0);
        }
      }
    }
  }
}

/** A stretch of a leg inside a polygon, both ends included. A corner touch has no length. */
interface Span { readonly p: AirspacePoly; readonly t0: number; t1: number; }

const cuts: number[] = [];
/** Append the stretches of `a` to `b` inside `p`, scaled to `tA..tB` of the leg. */
function pushSpans(p: AirspacePoly, ax: number, ay: number, bx: number, by: number, tA: number, tB: number, out: Span[]): void {
  if (Math.max(ax, bx) < p.x0 || Math.min(ax, bx) > p.x1 || Math.max(ay, by) < p.y0 || Math.min(ay, by) > p.y1) return;
  cuts.length = 0;
  pushSegPolyTs(p, ax, ay, bx, by, cuts);
  if (!cuts.length) {
    if (containsPt(p, 0.5 * (ax + bx), 0.5 * (ay + by))) out.push({ p, t0: tA, t1: tB });
    return;
  }
  cuts.sort((a, b) => a - b);
  const at = (c: number) => tA + (tB - tA) * c;
  const touch = (c: number) => out.push({ p, t0: at(c), t1: at(c) });
  let open: Span | undefined, covered = true; // `covered`: the last cut already ends a stretch
  for (let i = 0; i <= cuts.length; i++) {
    const c0 = i ? cuts[i - 1]! : 0, c1 = cuts[i] ?? 1, tm = 0.5 * (c0 + c1);
    if (c1 - c0 <= 1e-9) {
      if (!i) covered = false;
      else if (i === cuts.length && !covered) touch(c0);
    } else if (containsPt(p, ax + (bx - ax) * tm, ay + (by - ay) * tm)) {
      if (open) open.t1 = at(c1);
      else out.push(open = { p, t0: at(c0), t1: at(c1) });
      covered = true;
    } else {
      if (!covered) touch(c0);
      open = undefined;
      covered = false;
    }
  }
}

/** Add the stretches of the next piece to `spans` in leg order, joining those that a bin border or a piece split. */
function join(next: Span[], spans: Span[], last: Map<AirspacePoly, Span>): void {
  for (const s of next.sort((a, b) => a.t0 - b.t0)) {
    const l = last.get(s.p);
    if (l && s.t0 - l.t1 <= 1e-9) l.t1 = Math.max(l.t1, s.t1);
    else { last.set(s.p, s); spans.push(s); }
  }
}

/** Height limit where free-flight sectors open a control zone over all of `t0..t1`, else `-Infinity`. A sector that is only touched stays shut. */
function carvedCap(frees: readonly Span[], t0: number, t1: number, g: number, zoneTopM: number): number {
  const open = frees.filter(f => {
    const top = evalLim(f.p.ceil, g);
    return f.t1 > f.t0 && f.t0 <= t1 && f.t1 >= t0 && top > g && top <= zoneTopM + 1;
  });
  const topAt = (t: number) => {
    let best = -Infinity;
    for (const f of open) if (f.t0 <= t && f.t1 >= t) best = Math.max(best, evalLim(f.p.ceil, g));
    return best - BUF_M;
  };
  const ts = [t0, ...open.flatMap(f => [f.t0, f.t1]).filter(t => t > t0 && t < t1), t1].sort((a, b) => a - b);
  let cap = Infinity;
  for (let i = 1; i < ts.length; i++) if (ts[i]! - ts[i - 1]! > 1e-9) cap = Math.min(cap, topAt(0.5 * (ts[i]! + ts[i - 1]!)));
  return cap === Infinity ? topAt(t0) : cap;
}

/** The opt-in changes only this query's limits. Cached tiles and the 500 m step stay the same. */
export function createXcAirspaceIndex(tiles: ReadonlyMap<number, DecodedAirspaceTile>, controlled?: 'include'): XcAirspaceIndex {
  const limits = (kind: ZoneKind) => kind === 'nogo' || (kind === 'ctl' && controlled !== 'include');
  let empty = true, hasLimits = false, hasDanger = false, lastFree = false;
  let lastLim: ParsedLimit | null = null;
  for (const tile of tiles.values()) {
    for (const p of tile.polys) {
      if (p.kind === 'free') continue;
      empty = false;
      if (p.kind === 'danger') hasDanger = true;
      else if (limits(p.kind)) hasLimits = true;
    }
  }
  const visitSegBins = (
    lat0: number, lon0: number, lat1: number, lon1: number,
    fn: (tile: DecodedAirspaceTile, i0: number, i1: number, ax: number, ay: number, bx: number, by: number, u0: number, u1: number) => void
  ) => {
    const w0 = worldTile(lat0, lon0), fy1 = worldTile(lat1, lon1).fy;
    const dLon = ((((lon1 - lon0 + 180) % 360) + 360) % 360) - 180;
    const fx0 = w0.fx, fy0 = w0.fy, fx1 = fx0 + (dLon / 360) * TILES;
    const gx0 = Math.floor(Math.min(fx0, fx1)), gx1 = Math.floor(Math.max(fx0, fx1));
    const gy0 = Math.max(0, Math.floor(Math.min(fy0, fy1))), gy1 = Math.min(TILES - 1, Math.floor(Math.max(fy0, fy1)));
    for (let gx = gx0; gx <= gx1; gx++) {
      const tx = ((gx % TILES) + TILES) % TILES;
      for (let gy = gy0; gy <= gy1; gy++) {
        const tile = tiles.get(airspaceTileKey(tx, gy));
        if (!tile?.polys.length) continue;
        const lax = (fx0 - gx) * EXTENT, lay = (fy0 - gy) * EXTENT;
        const lbx = (fx1 - gx) * EXTENT, lby = (fy1 - gy) * EXTENT;
        if (!clipSeg(lax, lay, lbx, lby, 0, 0, EXTENT, EXTENT)) continue;
        const u0 = clipT0, u1 = clipT1;
        const sx0 = lax + (lbx - lax) * u0, sy0 = lay + (lby - lay) * u0;
        const sx1 = lax + (lbx - lax) * u1, sy1 = lay + (lby - lay) * u1;
        const bx0 = Math.max(0, Math.min(15, Math.min(sx0, sx1) >> 9));
        const bx1 = Math.max(0, Math.min(15, Math.max(sx0, sx1) >> 9));
        const by0 = Math.max(0, Math.min(15, Math.min(sy0, sy1) >> 9));
        const by1 = Math.max(0, Math.min(15, Math.max(sy0, sy1) >> 9));
        if (bx0 === bx1 && by0 === by1) {
          const b = by0 * 16 + bx0, i0 = tile.offsets[b]!, i1 = tile.offsets[b + 1]!;
          if (i0 < i1) fn(tile, i0, i1, sx0, sy0, sx1, sy1, u0, u1);
          continue;
        }
        for (let by = by0; by <= by1; by++) {
          for (let bx = bx0; bx <= bx1; bx++) {
            const b = by * 16 + bx, i0 = tile.offsets[b]!, i1 = tile.offsets[b + 1]!;
            if (i0 === i1 || !clipSeg(sx0, sy0, sx1, sy1, bx * 512, by * 512, (bx + 1) * 512, (by + 1) * 512)) continue;
            const ax = sx0 + (sx1 - sx0) * clipT0, ay = sy0 + (sy1 - sy0) * clipT0;
            const bxe = sx0 + (sx1 - sx0) * clipT1, bye = sy0 + (sy1 - sy0) * clipT1;
            fn(tile, i0, i1, ax, ay, bxe, bye, u0 + (u1 - u0) * clipT0, u0 + (u1 - u0) * clipT1);
          }
        }
      }
    }
  };

  const idx: XcAirspaceIndex = {
    empty,
    maxAltitudeM(lat: number, lon: number, groundM: number, lowGroundM?: number): number {
      lastFree = false;
      lastLim = null;
      if (!hasLimits) return Infinity;
      const { fx, fy } = worldTile(lat, lon), gx = Math.floor(fx), tx = ((gx % TILES) + TILES) % TILES;
      const ty = Math.min(TILES - 1, Math.max(0, Math.floor(fy)));
      const tile = tiles.get(airspaceTileKey(tx, ty));
      if (!tile?.polys.length) return Infinity;
      const px = (fx - gx) * EXTENT, py = (fy - ty) * EXTENT;
      const bin = Math.min(15, Math.max(0, py >> 9)) * 16 + Math.min(15, Math.max(0, px >> 9));
      const i0 = tile.offsets[bin]!, i1 = tile.offsets[bin + 1]!;
      if (i0 === i1) return Infinity;
      const { polys, indices } = tile;
      const g = Number.isFinite(groundM) ? groundM : 0, lo = lowOr(lowGroundM, g);
      let cap = Infinity, freeCap = Infinity;
      for (let k = i0; k < i1; k++) {
        const p = polys[indices[k]!]!;
        if (!limits(p.kind) || !containsPt(p, px, py)) continue;
        const fG = floorGround(p.floor, g, lo), fM = evalLim(p.floor, fG), cM = evalLim(p.ceil, g);
        if (cM <= g) continue;
        if (fM > fG + 1) {
          const cand = fM - BUF_M;
          if (cand < cap) { cap = cand; lastLim = p.floor; }
          continue;
        }
        // A taller overlapping wave box cannot cancel a gliding sector inside this control zone.
        let freeTop = -Infinity, freeLim: ParsedLimit | null = null;
        for (let j = i0; p.kind === 'ctl' && j < i1; j++) {
          const sector = polys[indices[j]!]!;
          if (sector.kind !== 'free') continue;
          const top = evalLim(sector.ceil, g);
          if (top > g && top > freeTop && top <= cM + 1 && containsPt(sector, px, py)) {
            freeTop = top;
            freeLim = sector.ceil;
          }
        }
        if (freeTop === -Infinity) {
          // Held at the surface. A flight-level floor estimated at or below this ground keeps its flight level for `blockingCeiling` (#2339).
          if (p.floor.fl === undefined) { lastLim = null; return -Infinity; }
          // Report the lowest such flight level, as every finite cap keeps the lowest bound.
          if (cap !== -Infinity || p.floor.fl < lastLim!.fl!) lastLim = p.floor;
          cap = -Infinity;
          continue;
        }
        const cand = freeTop - BUF_M;
        freeCap = Math.min(freeCap, cand);
        if (cand < cap) { cap = cand; lastLim = freeLim; }
      }
      lastFree = Number.isFinite(freeCap) && cap === freeCap;
      return cap;
    },
    blockingCeiling(lat: number, lon: number, groundM: number, lowGroundM?: number): BlockingAirspace | null {
      const cap = idx.maxAltitudeM(lat, lon, groundM, lowGroundM);
      if (cap === -Infinity && !lastLim) return { kind: 'surface' };
      if (cap === Infinity || !lastLim) return null;
      if (lastLim.fl !== undefined) {
        return lastLim.fl >= MIN_FLIGHT_LEVEL && lastLim.fl <= MAX_FLIGHT_LEVEL ? { kind: 'ceiling', flightLevel: lastLim.fl } : null;
      }
      return { kind: 'ceiling', floorM: lastLim.m, datum: lastLim.mode === 2 ? 'AGL' : 'MSL' };
    },
    hasFreeCarveout(lat: number, lon: number, groundM: number, lowGroundM?: number): boolean {
      return Number.isFinite(idx.maxAltitudeM(lat, lon, groundM, lowGroundM)) && lastFree;
    },
    traceLeg(lat0: number, lon0: number, lat1: number, lon1: number): LegAirspace {
      const caps: Span[] = [], frees: Span[] = [], dangers: Span[] = [], last = new Map<AirspacePoly, Span>();
      const dLat = lat1 - lat0, dLon = ((((lon1 - lon0 + 180) % 360) + 360) % 360) - 180;
      // Short enough that a straight piece on the tile stays within 3 m of the leg.
      const n = empty ? 0 : Math.max(1, Math.ceil(Math.abs(dLat) / 0.05));
      let pieces = 0, at = 0, cap0 = 0, danger0 = 0;
      /** Trace past `t1`, where most flights end, and leave behind what ended before `t0`. */
      const advance = (t0: number, t1: number) => {
        while (pieces < n && pieces / n <= t1 + 1e-9) trace(pieces++);
        if (t0 < at) cap0 = danger0 = 0;
        at = t0;
        while (cap0 < caps.length && caps[cap0]!.t1 < t0) cap0++;
        while (danger0 < dangers.length && dangers[danger0]!.t1 < t0) danger0++;
      };
      const trace = (i: number) => {
        const tA = i / n, tB = (i + 1) / n, c: Span[] = [], f: Span[] = [], d: Span[] = [];
        visitSegBins(lat0 + dLat * tA, lon0 + dLon * tA, lat0 + dLat * tB, lon0 + dLon * tB, (tile, i0, i1, ax, ay, bx, by, u0, u1) => {
          for (let k = i0; k < i1; k++) {
            const p = tile.polys[tile.indices[k]!]!, out = p.kind === 'danger' ? d : p.kind === 'free' ? f : limits(p.kind) ? c : null;
            if (out) pushSpans(p, ax, ay, bx, by, tA + (tB - tA) * u0, tA + (tB - tA) * u1, out);
          }
        });
        join(c, caps, last); join(f, frees, last); join(d, dangers, last);
      };
      return {
        edgeIn(t0: number, t1: number): number {
          advance(t0, t1);
          let edge = Infinity;
          for (const spans of [caps, dangers, frees]) {
            for (const s of spans) {
              if (s.t0 > Math.min(edge, t1)) break;
              const t = s.t0 >= t0 ? s.t0 : s.t1;
              if (t >= t0 && t <= t1) edge = Math.min(edge, t);
            }
          }
          return edge;
        },
        maxAltitudeM(t0: number, t1: number, groundM: number, lowGroundM?: number): number {
          const g = Number.isFinite(groundM) ? groundM : 0, lo = lowOr(lowGroundM, g);
          let cap = Infinity;
          advance(t0, t1);
          for (let i = cap0; i < caps.length; i++) {
            const s = caps[i]!;
            if (s.t0 > t1) break;
            if (s.t1 < t0) continue;
            const fG = floorGround(s.p.floor, g, lo), fM = evalLim(s.p.floor, fG), cM = evalLim(s.p.ceil, g);
            if (cM <= g) continue;
            if (fM > fG + 1) cap = Math.min(cap, fM - BUF_M);
            else cap = Math.min(cap, s.p.kind === 'nogo' ? -Infinity : carvedCap(frees, Math.max(s.t0, t0), Math.min(s.t1, t1), g, cM));
            if (cap === -Infinity) break;
          }
          return cap;
        },
        touchesDanger(t0: number, t1: number, groundM: number, altLoM: number, altHiM: number): boolean {
          const g = Number.isFinite(groundM) ? groundM : 0;
          advance(t0, t1);
          for (let i = danger0; i < dangers.length; i++) {
            const s = dangers[i]!;
            if (s.t0 > t1) break;
            const cM = evalLim(s.p.ceil, g);
            if (s.t1 >= t0 && cM > g && altHiM >= evalLim(s.p.floor, g) && altLoM <= cM) return true;
          }
          return false;
        }
      };
    },
    touchesDanger(lat: number, lon: number, groundM: number, altM: number, altHiM = altM): boolean {
      if (!hasDanger) return false;
      const { fx, fy } = worldTile(lat, lon), gx = Math.floor(fx), tx = ((gx % TILES) + TILES) % TILES;
      const ty = Math.min(TILES - 1, Math.max(0, Math.floor(fy)));
      const tile = tiles.get(airspaceTileKey(tx, ty));
      if (!tile?.polys.length) return false;
      const px = (fx - gx) * EXTENT, py = (fy - ty) * EXTENT;
      const bin = Math.min(15, Math.max(0, py >> 9)) * 16 + Math.min(15, Math.max(0, px >> 9));
      const i0 = tile.offsets[bin]!, i1 = tile.offsets[bin + 1]!;
      if (i0 === i1) return false;
      const { polys, indices } = tile;
      const g = Number.isFinite(groundM) ? groundM : 0;
      const lo = Math.min(altM, altHiM), hi = Math.max(altM, altHiM);
      for (let k = i0; k < i1; k++) {
        const p = polys[indices[k]!]!;
        if (p.kind !== 'danger') continue;
        const fM = evalLim(p.floor, g), cM = evalLim(p.ceil, g);
        if (cM > g && hi >= fM && lo <= cM && containsPt(p, px, py)) return true;
      }
      return false;
    }
  };
  return idx;
}
