/**
 * Zero-dependency OpenAIP `z7` Mapbox Vector Tile (`area` layer) decoder and fast spatial ceiling index (`XcAirspaceIndex`).
 * Enforces identical classification rules to `apps/preview/src/features/airspace/{airspace-format,airspace-query}.ts`:
 * - Hard blocks surface `nogo` (Prohibited, Restricted, TRA/TSA) and un-exempted surface `ctl` (airport CTR/ATZ, Class A–D).
 * - Honors official free-flight / gliding carve-out sectors (`k === 'notice'`, surface floor, finite ceiling, non-MATZ,
 *   such as `NZG755, CORONET PEAK` `SFC–5500 ft` inside `NZA756, QUEENSTOWN, CTR` `SFC–7500 ft`) up to their published ceiling.
 * - Caps flight ceilings beneath overhanging controlled/no-go shelves (`CTA`, `TMA`, `LTA`, `UTA`, restricted shelves) and
 *   normalizes legacy OpenAIP New Zealand Class B `CFZ` (dropped) and Class A `MBZ` (`radio`, non-limiting).
 * - Retains conditional `danger` polygons (`k === 'danger'`) for soft avoidance and cockpit flagging without hard-blocking.
 * - Enforces exact segment-polygon intersection against hard-blocked `nogo`/`ctl` polygons and vertical-bound checks for `danger`.
 */
export const AIRSPACE_TILE_ZOOM = 7;
const EXTENT = 8192, TILES = 1 << AIRSPACE_TILE_ZOOM, FOOT_M = 0.3048, BUF_M = 30, RAD = Math.PI / 180;

type ZoneKind = 'nogo' | 'ctl' | 'free' | 'danger';

interface ParsedLimit { readonly mode: 0 | 1 | 2 | 3; readonly m: number; readonly fl?: number; }
interface AirspacePoly {
  readonly kind: ZoneKind;
  readonly floor: ParsedLimit;
  readonly ceil: ParsedLimit;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly rings: readonly Int32Array[];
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

export interface XcAirspaceIndex {
  readonly empty?: boolean;
  maxAltitudeM(lat: number, lon: number, groundM: number): number;
  readonly blockingCeiling?: (lat: number, lon: number, groundM: number) => BlockingAirspace | null;
  readonly hasFreeCarveout?: (lat: number, lon: number, groundM: number) => boolean;
  readonly segmentMaxAltitudeM?: (lat0: number, lon0: number, lat1: number, lon1: number, groundM: number) => number;
  readonly touchesDanger?: (lat: number, lon: number, groundM: number, altM: number, altHiM?: number) => boolean;
  readonly segmentTouchesDanger?: (lat0: number, lon0: number, lat1: number, lon1: number, groundM: number, altLoM: number, altHiM?: number) => boolean;
}

const airspaceTileKey = (x: number, y: number): number => x * TILES + y;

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
  const dLat = radiusM / 111_195, dLon = dLat / Math.cos(Math.min(85, Math.abs(lat) + dLat) * RAD);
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
  if (isCeil && raw === 'UNL') return { mode: 3, m: Infinity };
  const [vStr, u, d, extra] = raw.split(' '), v = Number(vStr);
  if (!vStr || !Number.isFinite(v) || v < 0 || extra !== undefined) malformed();
  if (u === 'FL') {
    if (d !== 'STD') malformed();
    const std = v * 100 * FOOT_M;
    return { mode: 1, m: isCeil && !free ? (std + 300) * 1.08 : Math.max(0, (std - 460) * 0.92), fl: v };
  }
  if ((u !== 'ft' && u !== 'm') || (d !== 'GND' && d !== 'MSL')) malformed();
  return v === 0 ? { mode: 0, m: 0 } : { mode: d === 'GND' ? 2 : 1, m: u === 'ft' ? v * FOOT_M : v };
}

const evalLim = (lim: ParsedLimit, g: number) => lim.mode === 0 ? g : lim.mode === 2 ? lim.m + g : lim.m;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
function malformed(): never { throw new Error('Invalid airspace tile'); }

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
      if (pos !== ts1 || fStr === undefined || !['ctl', 'nogo', 'notice', 'radio', 'danger'].includes(k) || !n) malformed();
      if (k === 'ctl' && ((c === 'B' && /^NZC\d.*\bCFZ\b/i.test(n)) || (c === 'A' && /^NZB\d.*\bMBZ\b/i.test(n)))) continue;
      const floor = parseLim(fStr, false), ceil = parseLim(tStr, true, k === 'notice');
      if (floor.mode === 0 && ceil.mode === 0) malformed();
      const kind: ZoneKind | null = k === 'nogo' ? 'nogo'
        : k === 'danger' ? 'danger'
        : k === 'ctl' ? (!((c === 'F' || c === 'G') && ceil.mode === 3) ? 'ctl' : null)
        : (k === 'notice' && fStr && floor.mode === 0 && ceil.mode !== 3 && !/\bMATZ\b/i.test(n) && !/\bMATZ\b/i.test(short) ? 'free' : null);
      if (!kind) continue;

      pos = gs0;
      const rings: Int32Array[] = [];
      let cur: number[] = [], cx = 0, cy = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const flush = () => { if (cur.length >= 6) rings.push(Int32Array.from(cur)); cur = []; };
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
  for (const ring of p.rings) {
    for (let i = 0, n = ring.length, j = n - 2; i < n; j = i, i += 2) {
      const ax = ring[i]!, ay = ring[i + 1]!, bx = ring[j]!, by = ring[j + 1]!;
      if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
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

function segsIntersect(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  if (Math.max(ax, bx) < Math.min(cx, dx) || Math.min(ax, bx) > Math.max(cx, dx)
    || Math.max(ay, by) < Math.min(cy, dy) || Math.min(ay, by) > Math.max(cy, dy)) return false;
  const abx = bx - ax, aby = by - ay;
  const d1 = abx * (cy - ay) - aby * (cx - ax), d2 = abx * (dy - ay) - aby * (dx - ax);
  if ((d1 > 0 && d2 > 0) || (d1 < 0 && d2 < 0)) return false;
  const cdx = dx - cx, cdy = dy - cy;
  const d3 = cdx * (ay - cy) - cdy * (ax - cx), d4 = cdx * (by - cy) - cdy * (bx - cx);
  return !((d3 > 0 && d4 > 0) || (d3 < 0 && d4 < 0));
}

function segHitsPoly(p: AirspacePoly, ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): boolean {
  if (x1 < p.x0 || x0 > p.x1 || y1 < p.y0 || y0 > p.y1) return false;
  if (containsPt(p, ax, ay) || containsPt(p, bx, by)) return true;
  for (const ring of p.rings) {
    for (let i = 0, n = ring.length, j = n - 2; i < n; j = i, i += 2) {
      if (segsIntersect(ax, ay, bx, by, ring[i]!, ring[i + 1]!, ring[j]!, ring[j + 1]!)) return true;
    }
  }
  return false;
}

function pushSegPolyTs(p: AirspacePoly, ax: number, ay: number, bx: number, by: number, out: number[]): void {
  const sdx = bx - ax, sdy = by - ay;
  for (const ring of p.rings) {
    for (let i = 0, n = ring.length, j = n - 2; i < n; j = i, i += 2) {
      const cx = ring[i]!, cy = ring[i + 1]!, dx = ring[j]!, dy = ring[j + 1]!;
      if (!segsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) continue;
      const rdx = dx - cx, rdy = dy - cy, den = sdx * rdy - sdy * rdx;
      if (Math.abs(den) > 1e-9) out.push(Math.max(0, Math.min(1, ((cx - ax) * rdy - (cy - ay) * rdx) / den)));
      else if (Math.abs(sdx) >= Math.abs(sdy) && Math.abs(sdx) > 1e-9) {
        out.push(Math.max(0, Math.min(1, (cx - ax) / sdx)), Math.max(0, Math.min(1, (dx - ax) / sdx)));
      } else if (Math.abs(sdy) > 1e-9) {
        out.push(Math.max(0, Math.min(1, (cy - ay) / sdy)), Math.max(0, Math.min(1, (dy - ay) / sdy)));
      } else {
        out.push(0);
      }
    }
  }
}

function ctlCarvedCap(p: AirspacePoly, frees: readonly AirspacePoly[], ax: number, ay: number, bx: number, by: number, g: number): number {
  const ts = [0, 1];
  pushSegPolyTs(p, ax, ay, bx, by, ts);
  const ctlCrossings = ts.slice(2);
  for (const f of frees) pushSegPolyTs(f, ax, ay, bx, by, ts);
  ts.sort((a, b) => a - b);
  let carved = Infinity, anyIn = false;
  const bestFreeAt = (mx: number, my: number) => {
    let best = -Infinity;
    for (const f of frees) {
      const top = evalLim(f.ceil, g);
      if (top > best && containsPt(f, mx, my)) best = top;
    }
    return best;
  };
  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i]!, t1 = ts[i + 1]!;
    if (t1 - t0 <= 1e-7) continue;
    const tm = 0.5 * (t0 + t1), mx = ax + (bx - ax) * tm, my = ay + (by - ay) * tm;
    if (!containsPt(p, mx, my)) continue;
    anyIn = true;
    const best = bestFreeAt(mx, my);
    if (best === -Infinity) return -Infinity;
    carved = Math.min(carved, best - BUF_M);
  }
  if (!anyIn) {
    if (!ctlCrossings.length) return -Infinity;
    for (const t of ctlCrossings) {
      const best = bestFreeAt(ax + (bx - ax) * t, ay + (by - ay) * t);
      if (best === -Infinity) return -Infinity;
      carved = Math.min(carved, best - BUF_M);
    }
  }
  return carved;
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
    fn: (tile: DecodedAirspaceTile, i0: number, i1: number, ax: number, ay: number, bx: number, by: number) => boolean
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
        const sx0 = lax + (lbx - lax) * clipT0, sy0 = lay + (lby - lay) * clipT0;
        const sx1 = lax + (lbx - lax) * clipT1, sy1 = lay + (lby - lay) * clipT1;
        const bx0 = Math.max(0, Math.min(15, Math.min(sx0, sx1) >> 9));
        const bx1 = Math.max(0, Math.min(15, Math.max(sx0, sx1) >> 9));
        const by0 = Math.max(0, Math.min(15, Math.min(sy0, sy1) >> 9));
        const by1 = Math.max(0, Math.min(15, Math.max(sy0, sy1) >> 9));
        if (bx0 === bx1 && by0 === by1) {
          const b = by0 * 16 + bx0, i0 = tile.offsets[b]!, i1 = tile.offsets[b + 1]!;
          if (i0 < i1 && !fn(tile, i0, i1, sx0, sy0, sx1, sy1)) return;
          continue;
        }
        for (let by = by0; by <= by1; by++) {
          for (let bx = bx0; bx <= bx1; bx++) {
            const b = by * 16 + bx, i0 = tile.offsets[b]!, i1 = tile.offsets[b + 1]!;
            if (i0 === i1 || !clipSeg(sx0, sy0, sx1, sy1, bx * 512, by * 512, (bx + 1) * 512, (by + 1) * 512)) continue;
            const ax = sx0 + (sx1 - sx0) * clipT0, ay = sy0 + (sy1 - sy0) * clipT0;
            const bxe = sx0 + (sx1 - sx0) * clipT1, bye = sy0 + (sy1 - sy0) * clipT1;
            if (!fn(tile, i0, i1, ax, ay, bxe, bye)) return;
          }
        }
      }
    }
  };

  const idx: XcAirspaceIndex = {
    empty,
    maxAltitudeM(lat: number, lon: number, groundM: number): number {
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
      const g = Number.isFinite(groundM) ? groundM : 0;
      let cap = Infinity, freeCap = Infinity;
      for (let k = i0; k < i1; k++) {
        const p = polys[indices[k]!]!;
        if (!limits(p.kind) || !containsPt(p, px, py)) continue;
        const fM = evalLim(p.floor, g), cM = evalLim(p.ceil, g);
        if (cM <= g) continue;
        if (fM > g + 1) {
          const cand = fM - BUF_M;
          if (cand < cap) { cap = cand; lastLim = p.floor; }
          continue;
        }
        if (p.kind === 'nogo') return -Infinity;
        // A taller overlapping wave box cannot cancel a gliding sector inside this control zone.
        let freeTop = -Infinity, freeLim: ParsedLimit | null = null;
        for (let j = i0; j < i1; j++) {
          const sector = polys[indices[j]!]!;
          if (sector.kind !== 'free') continue;
          const top = evalLim(sector.ceil, g);
          if (top > g && top > freeTop && top <= cM + 1 && containsPt(sector, px, py)) {
            freeTop = top;
            freeLim = sector.ceil;
          }
        }
        if (freeTop === -Infinity) return -Infinity;
        const cand = freeTop - BUF_M;
        freeCap = Math.min(freeCap, cand);
        if (cand < cap) { cap = cand; lastLim = freeLim; }
      }
      lastFree = Number.isFinite(freeCap) && cap === freeCap;
      return cap;
    },
    blockingCeiling(lat: number, lon: number, groundM: number): BlockingAirspace | null {
      const cap = idx.maxAltitudeM(lat, lon, groundM);
      if (cap === -Infinity) return { kind: 'surface' };
      if (!Number.isFinite(cap) || !lastLim) return null;
      if (lastLim.fl !== undefined) {
        return lastLim.fl >= 1 && lastLim.fl <= 999 ? { kind: 'ceiling', flightLevel: lastLim.fl } : null;
      }
      return { kind: 'ceiling', floorM: lastLim.m, datum: lastLim.mode === 2 ? 'AGL' : 'MSL' };
    },
    hasFreeCarveout(lat: number, lon: number, groundM: number): boolean {
      return Number.isFinite(idx.maxAltitudeM(lat, lon, groundM)) && lastFree;
    },
    segmentMaxAltitudeM(lat0: number, lon0: number, lat1: number, lon1: number, groundM: number): number {
      if (!hasLimits) return Infinity;
      const g = Number.isFinite(groundM) ? groundM : 0;
      let cap = Infinity;
      visitSegBins(lat0, lon0, lat1, lon1, (tile, i0, i1, ax, ay, bx, by) => {
        const { polys, indices } = tile;
        const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx), y0 = Math.min(ay, by), y1 = Math.max(ay, by);
        for (let k = i0; k < i1; k++) {
          const p = polys[indices[k]!]!;
          if (!limits(p.kind)) continue;
          const fM = evalLim(p.floor, g), cM = evalLim(p.ceil, g);
          if (cM <= g || !segHitsPoly(p, ax, ay, bx, by, x0, y0, x1, y1)) continue;
          if (fM > g + 1) {
            cap = Math.min(cap, fM - BUF_M);
            continue;
          }
          if (p.kind === 'nogo') { cap = -Infinity; return false; }
          const frees: AirspacePoly[] = [];
          for (let j = i0; j < i1; j++) {
            const sector = polys[indices[j]!]!;
            if (sector.kind !== 'free') continue;
            const top = evalLim(sector.ceil, g);
            if (top > g && top <= cM + 1 && segHitsPoly(sector, ax, ay, bx, by, x0, y0, x1, y1)) frees.push(sector);
          }
          if (!frees.length) { cap = -Infinity; return false; }
          const carved = ctlCarvedCap(p, frees, ax, ay, bx, by, g);
          if (carved === -Infinity) { cap = -Infinity; return false; }
          cap = Math.min(cap, carved);
        }
        return true;
      });
      return cap;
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
    },
    segmentTouchesDanger(lat0: number, lon0: number, lat1: number, lon1: number, groundM: number, altLoM: number, altHiM = altLoM): boolean {
      if (!hasDanger) return false;
      const g = Number.isFinite(groundM) ? groundM : 0;
      const lo = Math.min(altLoM, altHiM), hi = Math.max(altLoM, altHiM);
      let hit = false;
      visitSegBins(lat0, lon0, lat1, lon1, (tile, i0, i1, ax, ay, bx, by) => {
        const { polys, indices } = tile;
        const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx), y0 = Math.min(ay, by), y1 = Math.max(ay, by);
        for (let k = i0; k < i1; k++) {
          const p = polys[indices[k]!]!;
          if (p.kind !== 'danger') continue;
          const fM = evalLim(p.floor, g), cM = evalLim(p.ceil, g);
          if (cM > g && hi >= fM && lo <= cM && segHitsPoly(p, ax, ay, bx, by, x0, y0, x1, y1)) { hit = true; return false; }
        }
        return true;
      });
      return hit;
    }
  };
  return idx;
}
