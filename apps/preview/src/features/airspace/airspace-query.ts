import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { flightLevelM, limitsFlight, type ChartAirspace } from '@av/windgram/airspace';
import type { RouteAirspace } from '@av/windgram/route-section';
import {
  boxText, ceilingHighM, limitText, floorLowM, nzLegacy, isSurface, limitMetres, parseLimitKey, tagText, tileKey, TILE_EXTENT, TILE_ZOOM,
  type AirspaceLimit, type AreaProps
} from './airspace-format';
import { airspaceTile, resetAirspacePresence } from './airspace-tiles';
import { pathBetween, pointAlong, type Turnpoint } from '../route/route-model';

export { UNKNOWN_AIRSPACE } from '@av/windgram/airspace';

/** One part of an airspace in its z7 tile: properties, rings and their bounds, tile units. */
interface Part {
  readonly props: AreaProps;
  readonly rings: readonly (readonly { x: number; y: number }[])[];
  readonly box: readonly [number, number, number, number];
}

const TILES = 2 ** TILE_ZOOM, CACHED = 16;
const parts = new Map<number, Promise<readonly Part[]>>();

/** `lat`/`lon` in tiles at `TILE_ZOOM`, unclamped. */
function world(lat: number, lon: number) {
  const sin = Math.sin(lat * Math.PI / 180);
  return { fx: (lon + 180) / 360 * TILES, fy: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * TILES };
}

/** The tile under `lat`/`lon` and the point's place in it, tile units. */
function inTile(lat: number, lon: number) {
  const { fx, fy } = world(lat, lon);
  const x = Math.min(TILES - 1, Math.floor(fx)), y = Math.min(TILES - 1, Math.max(0, Math.floor(fy)));
  return { x, y, px: (fx - x) * TILE_EXTENT, py: (fy - y) * TILE_EXTENT };
}

/** A tile's airspace parts (including `notice`, excluding legacy NZ CFZ), decoded once; the last few tiles stay cached. */
function partsIn(x: number, y: number): Promise<readonly Part[]> {
  const key = tileKey(x, y), cached = parts.get(key);
  if (cached) { parts.delete(key); parts.set(key, cached); return cached; }
  const loading = airspaceTile(x, y).then(bytes => {
    const layer = bytes && new VectorTile(new PbfReader(bytes)).layers.area;
    if (!layer) return [];
    const out: Part[] = [];
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i), p = f.properties as unknown as AreaProps;
      const nz = p.k === 'ctl' ? nzLegacy(p.n, p.c) : null;
      if (nz === 'cfz') continue;
      if (nz) { p.k = 'radio'; p.c = 'G'; p.e = 6; }
      out.push({ props: p, rings: f.loadGeometry(), box: f.bbox() as [number, number, number, number] });
    }
    return out;
  });
  loading.catch(() => parts.delete(key));
  parts.set(key, loading);
  if (parts.size > CACHED) parts.delete(parts.keys().next().value!);
  return loading;
}

/** Even-odd over every ring, so holes and multi-part features count right. */
function contains({ rings, box }: Part, px: number, py: number): boolean {
  if (px < box[0] || py < box[1] || px > box[2] || py > box[3]) return false;
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]!, b = ring[j]!;
      if ((a.y > py) !== (b.y > py) && px < (b.x - a.x) * (py - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
  }
  return inside;
}

/** Rows of a part's ring edges for `crosses`, built on first use: a route step only tests the edges in its rows. */
const BAND = 128;
const edgeBands = new WeakMap<Part, Map<number, number[]>>();
function bandsOf(part: Part): Map<number, number[]> {
  let bands = edgeBands.get(part);
  if (bands) return bands;
  bands = new Map();
  for (const ring of part.rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]!, b = ring[j]!;
      for (let band = Math.floor(Math.min(a.y, b.y) / BAND); band <= Math.floor(Math.max(a.y, b.y) / BAND); band++) {
        const row = bands.get(band) ?? [];
        row.push(a.x, a.y, b.x, b.y);
        bands.set(band, row);
      }
    }
  }
  edgeBands.set(part, bands);
  return bands;
}

/** Whether segment p–q meets any ring edge of `part` (tile units). */
function crosses(part: Part, px: number, py: number, qx: number, qy: number): boolean {
  const { box } = part, loX = Math.min(px, qx), hiX = Math.max(px, qx), loY = Math.min(py, qy), hiY = Math.max(py, qy);
  if (hiX < box[0] || hiY < box[1] || loX > box[2] || loY > box[3]) return false;
  const side = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
  const bands = bandsOf(part);
  for (let band = Math.floor(loY / BAND); band <= Math.floor(hiY / BAND); band++) {
    const row = bands.get(band);
    if (!row) continue;
    for (let k = 0; k < row.length; k += 4) {
      const ax = row[k]!, ay = row[k + 1]!, bx = row[k + 2]!, by = row[k + 3]!;
      if (Math.max(ax, bx) < loX || Math.min(ax, bx) > hiX || Math.max(ay, by) < loY || Math.min(ay, by) > hiY) continue;
      if (side(px, py, qx, qy, ax, ay) !== side(px, py, qx, qy, bx, by) && side(ax, ay, bx, by, px, py) !== side(ax, ay, bx, by, qx, qy)) return true;
    }
  }
  return false;
}

/**
 * Airspace the route's line between two reads (`line`, turnpoints included) passes through without either read inside it
 * (`skipA`, `skipB`): a corner or a narrow strip between reads. The line is placed in the first read's tile (`tile`, with
 * its `parts`), whose buffer holds parts reaching a read step past it.
 */
function airspaceBetween(tile: { x: number; y: number }, parts: readonly Part[], line: readonly { lat: number; lon: number }[], skipA: readonly AreaProps[], skipB: readonly AreaProps[], includeNotice = false): AreaProps[] {
  const found: AreaProps[] = [];
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1]!, b = line[k]!;
    if (Math.abs(b.lon - a.lon) > 180) continue;
    const p = world(a.lat, a.lon), q = world(b.lat, b.lon);
    const px = (p.fx - tile.x) * TILE_EXTENT, py = (p.fy - tile.y) * TILE_EXTENT, qx = (q.fx - tile.x) * TILE_EXTENT, qy = (q.fy - tile.y) * TILE_EXTENT;
    const loX = Math.min(px, qx), hiX = Math.max(px, qx), loY = Math.min(py, qy), hiY = Math.max(py, qy);
    for (const part of parts) {
      const { box, props } = part, id = props.id;
      if (!includeNotice && props.k === 'notice') continue;
      if (hiX < box[0] || hiY < box[1] || loX > box[2] || loY > box[3]) continue;
      if (!skipA.some(other => other.id === id) && !skipB.some(other => other.id === id) && !found.some(other => other.id === id) && crosses(part, px, py, qx, qy)) found.push(props);
    }
  }
  return found;
}

/** Airspace of a tile's `parts` over tile position `px`, `py`, one per openAIP airspace. */
function overIn(parts: readonly Part[], px: number, py: number, includeNotice = false): AreaProps[] {
  const seen = new Set<string>();
  return parts.filter(part => (includeNotice || part.props.k !== 'notice') && contains(part, px, py) && !seen.has(part.props.id) && seen.add(part.props.id)).map(part => part.props);
}

/** Airspace over `point`, one per openAIP airspace. */
async function airspaceOver(lat: number, lon: number): Promise<AreaProps[]> {
  const { x, y, px, py } = inTile(lat, lon);
  return overIn(await partsIn(x, y), px, py);
}

function identity(props: AreaProps, floor: AirspaceLimit, ceiling: AirspaceLimit) {
  const kind = props.k as ChartAirspace['kind'];
  const equipment: ChartAirspace['equipment'] = props.e === 5 ? 'TMZ' : props.e === 6 ? 'RMZ' : undefined;
  if (!equipment || kind !== 'radio') return { kind, tag: tagText(props.s, props.c, floor, ceiling) };
  const tag = [equipment, props.n, props.c, `${limitText(floor)}–${limitText(ceiling)}`].filter(Boolean).join(' ');
  return { kind, tag, equipment } as const;
}

const limits = (props: AreaProps) => ({ floor: parseLimitKey(props.f), ceiling: parseLimitKey(props.t) });

/** Airspace over the point for the Windgram, lowest floor first: flight levels drawn on each hour's pressure, AGL on the chart's ground. */
export async function airspaceAt(lat: number, lon: number): Promise<ChartAirspace[]> {
  resetAirspacePresence();
  const chartLimit = (limit: AirspaceLimit, high: boolean) => limit.u === 'UNL' ? null
    : limit.u === 'FL' ? { m: high ? ceilingHighM(limit, 0) : floorLowM(limit), fl: limit.v, text: boxText(limit) }
      : { m: limitMetres(limit), ...limit.d === 'GND' ? { agl: true } : {}, text: boxText(limit) };
  return (await airspaceOver(lat, lon)).sort((a, b) => a.lo - b.lo).map(props => {
    const { floor, ceiling } = limits(props);
    return { ...identity(props, floor, ceiling), cls: props.c, floor: isSurface(floor) ? null : chartLimit(floor, false), ceiling: chartLimit(ceiling, true) };
  });
}

/** Route reads at least this often, m (at most `MAX_READS`); same-airspace stretches this close join. */
const READ_STEP_M = 100, MAX_READS = 4000, JOIN_M = 500;

/** Airspace along a route: the zones in the tiles that loaded, and the stretches (`[fromM, toM]`) whose tile failed. */
interface RouteAirspaceRead {
  readonly zones: RouteAirspace[];
  readonly unknown: [number, number][];
}

/**
 * Airspace along a route, one entry per stretch an airspace covers, read every ~100 m so a small zone between ground
 * samples shows; a stretch reaches halfway to the neighbouring reads, a zone the line only clips between two reads covers
 * the span between them, and stretches of one airspace under 500 m apart join for drawing (never across a stretch whose
 * tile failed); `spans` keeps the stretches as read, for the cursor.
 * Limits are m MSL drawn at least as thick as the airspace: flight-level floors low and ceilings high, AGL floors
 * over the lowest ground in reach of the stretch (`groundLow`) and ceilings over the highest (`ground`). A gap withholds
 * the affected AGL boundary. A failed tile leaves its reads unknown.
 */
export async function airspaceAlong(
  route: { readonly points: readonly Turnpoint[]; readonly cumulative: readonly number[] },
  { groundAt, ground, groundLow = ground }: { readonly groundAt: readonly number[]; readonly ground: ArrayLike<number>; readonly groundLow?: ArrayLike<number> }
): Promise<RouteAirspaceRead> {
  resetAirspacePresence();
  const length = route.cumulative.at(-1) ?? 0, count = Math.ceil(length / Math.max(READ_STEP_M, length / MAX_READS)) + 1;
  const reads = Array.from({ length: count }, (_, i) => length * i / Math.max(1, count - 1));
  const at = reads.map(atM => pointAlong(route.points, route.cumulative, atM)), cells = at.map(({ lat, lon }) => inTile(lat, lon));
  // Each tile the route crosses, loaded once before any read, so a long route can't push its first tiles out of the cache.
  const keys = [...new Set(cells.map(cell => tileKey(cell.x, cell.y)))];
  const loaded = await Promise.all(keys.map(key => partsIn(Math.floor(key / TILES), key % TILES).catch(() => null)));
  const tileParts = new Map(keys.map((key, i) => [key, loaded[i]!]));
  const partsAt = (i: number) => tileParts.get(tileKey(cells[i]!.x, cells[i]!.y))!;
  const over = cells.map((cell, i) => overIn(partsAt(i) ?? [], cell.px, cell.py));
  // Airspace the line crosses between two reads with neither inside covers the span between them; the line follows any
  // turnpoint between the two. Not where either read's tile failed: that stretch is unknown.
  const turns = route.cumulative.slice(1, -1);
  const between = at.slice(1).map((next, i) => !partsAt(i) || !partsAt(i + 1) ? [] : airspaceBetween(cells[i]!, partsAt(i)!,
    turns.some(m => m > reads[i]! && m < reads[i + 1]!) ? pathBetween(route.points, route.cumulative, reads[i]!, reads[i + 1]!).map(([lon, lat]) => ({ lat, lon })) : [at[i]!, next],
    over[i]!, over[i + 1]!));
  const half = (reads[1] ?? 0) / 2, groundStep = (groundAt[1] ?? 0) - (groundAt[0] ?? 0);
  const unknown: [number, number][] = [];
  reads.forEach((atM, i) => {
    if (partsAt(i)) return;
    const fromM = Math.max(0, atM - half), toM = Math.min(length, atM + half), last = unknown.at(-1);
    if (last && fromM <= last[1] + 0.01) last[1] = toM; else unknown.push([fromM, toM]);
  });
  const runs = new Map<string, { props: AreaProps; fromM: number; toM: number; spans: [number, number][] }[]>();
  const add = (props: AreaProps, fromM: number, toM: number) => {
    const own = runs.get(props.id) ?? [], last = own.at(-1);
    if (last && fromM - last.toM <= JOIN_M && !unknown.some(([a, b]) => a < fromM && b > last.toM)) {
      last.toM = Math.max(last.toM, toM);
      const span = last.spans.at(-1)!;
      if (fromM <= span[1] + 0.01) span[1] = Math.max(span[1], toM); else last.spans.push([fromM, toM]);
    } else own.push({ props, fromM, toM, spans: [[fromM, toM]] });
    runs.set(props.id, own);
  };
  over.forEach((list, i) => {
    for (const props of list) add(props, Math.max(0, reads[i]! - half), Math.min(length, reads[i]! + half));
    for (const props of between[i] ?? []) add(props, reads[i]!, reads[i + 1]!);
  });
  const groundIn = (fromM: number, toM: number) => {
    let low = Infinity, high = -Infinity;
    for (const [i, at] of groundAt.entries()) {
      if (at < fromM - groundStep) continue;
      if (at > toM + groundStep) break;
      low = Math.min(low, groundLow[i]!);
      high = Math.max(high, ground[i]!);
    }
    return { low: Number.isFinite(low) ? low : null, high: Number.isFinite(high) ? high : null };
  };
  const zones = [...runs.values()].flat().map(({ props, fromM, toM, spans }) => {
    const { floor, ceiling } = limits(props), { low, high } = groundIn(fromM, toM), kind = props.k as ChartAirspace['kind'];
    const agl = (limit: AirspaceLimit) => limit.u !== 'UNL' && limit.u !== 'FL' && limit.d === 'GND', unknownTop = agl(ceiling) && high === null;
    const unknownFloor = agl(floor) && !isSurface(floor) && low === null;
    const missing = unknownFloor || unknownTop, area = identity(props, floor, ceiling);
    const tag = missing && !area.equipment && !isSurface(floor) ? `${area.tag}–${limitText(ceiling)}` : area.tag;
    return {
      ...area, tag, fromM, toM, ...spans.length > 1 ? { spans } : {},
      floorM: isSurface(floor) || unknownFloor ? null : agl(floor) ? limitMetres(floor) + (low ?? 0) : floorLowM(floor),
      ceilingM: unknownTop || ceiling.u === 'UNL' ? null : ceilingHighM(ceiling, high ?? 0),
      ...missing ? { terrainMissing: true } : {},
      ...floor.u === 'FL' ? { flFloor: true } : {},
      boxed: limitsFlight(kind, props.c, ceiling.u === 'UNL') && !missing
    };
  }).sort((a, b) => a.fromM - b.fromM);
  return { zones, unknown };
}

/** Metres per z7 tile unit at `lat` (Mercator scale). */
const metresPerTileUnit = (lat: number) => 40_075_016.686 * Math.cos(lat * Math.PI / 180) / (TILES * TILE_EXTENT);

function pointToSegmentDistSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay, lenSq = dx * dx + dy * dy;
  const t = lenSq ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
  return (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
}

/** Loads all z7 tiles overlapping a `radiusM` square around `(lat, lon)`, with center coords in each tile. */
async function tilesAround(lat: number, lon: number, radiusM: number) {
  const dLat = radiusM / 111_195, dLon = dLat / Math.max(0.05, Math.cos(lat * Math.PI / 180));
  const a = world(Math.min(85, lat + dLat), lon - dLon), b = world(Math.max(-85, lat - dLat), lon + dLon);
  const y0 = Math.max(0, Math.floor(Math.min(a.fy, b.fy))), y1 = Math.min(TILES - 1, Math.floor(Math.max(a.fy, b.fy)));
  const x0 = Math.floor(Math.min(a.fx, b.fx)), x1 = Math.floor(Math.max(a.fx, b.fx));
  const coords: { x: number; y: number }[] = [];
  for (let gx = x0; gx <= x1; gx++) {
    const x = ((gx % TILES) + TILES) % TILES;
    for (let y = y0; y <= y1; y++) coords.push({ x, y });
  }
  const center = world(lat, lon);
  const loaded = await Promise.all(coords.map(({ x, y }) => partsIn(x, y).catch(() => null)));
  return coords.map(({ x, y }, i) => {
    let dx = center.fx - x;
    if (dx > TILES / 2) dx -= TILES; else if (dx < -TILES / 2) dx += TILES;
    return { x, y, cx: dx * TILE_EXTENT, cy: (center.fy - y) * TILE_EXTENT, parts: loaded[i] ?? null };
  });
}

/** Shortest lateral distance (m) from `(lat, lon)` to any `ctl`, `nogo`, or `danger` polygon within `radiusM` (default 5 km), or null. */
export async function nearbyAirspaceDistanceM(lat: number, lon: number, radiusM = 5_000): Promise<number | null> {
  resetAirspacePresence();
  const mPerUnit = metresPerTileUnit(lat);
  if (!(mPerUnit > 0)) return null;
  const rUnits = radiusM / mPerUnit, rUnitsSq = rUnits * rUnits;
  let minSq = Infinity;
  for (const { cx, cy, parts } of await tilesAround(lat, lon, radiusM)) {
    if (!parts) continue;
    for (const part of parts) {
      const k = part.props.k;
      if (k !== 'ctl' && k !== 'nogo' && k !== 'danger') continue;
      const { box } = part;
      if (cx + rUnits < box[0] || cx - rUnits > box[2] || cy + rUnits < box[1] || cy - rUnits > box[3]) continue;
      if (contains(part, cx, cy)) return 0;
      for (const ring of part.rings) {
        for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
          const dSq = pointToSegmentDistSq(cx, cy, ring[b]!.x, ring[b]!.y, ring[a]!.x, ring[a]!.y);
          if (dSq < minSq) minSq = dSq;
        }
      }
    }
  }
  return minSq <= rUnitsSq ? Math.sqrt(minSq) * mPerUnit : null;
}

/** One airspace shelf along a directional cross-section slice. */
export interface SliceShelf {
  readonly id: string;
  readonly kind: AreaProps['k'];
  readonly cls: string;
  readonly equipment?: 'TMZ' | 'RMZ';
  readonly name: string;
  readonly shortName: string;
  readonly limitsText: string;
  readonly fromM: number;
  readonly toM: number;
  readonly floorM: number | null;
  readonly ceilingM: number | null;
  readonly lateralDistM: number;
  readonly terrainMissing?: boolean;
}

interface CompassPolygon {
  readonly id: string;
  readonly kind: AreaProps['k'];
  readonly rings: readonly (readonly [number, number][])[];
}

interface SliceOptions {
  readonly lat: number;
  readonly lon: number;
  readonly azimuthDeg: number;
  readonly radiusM?: number;
  readonly groundM?: ArrayLike<number>;
  readonly levels?: readonly { readonly pressureHpa: number | null; readonly heightM: number | null }[];
}

export interface AirspaceSliceData {
  readonly radiusM: number;
  readonly azimuthDeg: number;
  readonly shelves: readonly SliceShelf[];
  readonly footprints: readonly CompassPolygon[];
  readonly tileFailed: boolean;
}

const SLICE_ORDER: Readonly<Record<AreaProps['k'], number>> = { notice: 0, radio: 1, ctl: 2, danger: 3, nogo: 4 };

/** Directional vertical airspace cross-section (`-radiusM..+radiusM`) + top-down footprints for the mini compass ring. */
export async function airspaceSlice(options: SliceOptions): Promise<AirspaceSliceData> {
  resetAirspacePresence();
  const radiusM = options.radiusM ?? 20_000, azimuthDeg = ((options.azimuthDeg % 360) + 360) % 360;
  const rad = azimuthDeg * Math.PI / 180, sin = Math.sin(rad), cos = Math.cos(rad);
  const cosLat = Math.max(0.05, Math.cos(options.lat * Math.PI / 180)), count = 161;
  const samples = Array.from({ length: count }, (_, i) => {
    const offsetM = -radiusM + (2 * radiusM * i) / (count - 1);
    return { lat: options.lat + (offsetM * cos) / 111_195, lon: options.lon + (offsetM * sin) / (111_195 * cosLat), offsetM };
  });
  const cells = samples.map(({ lat, lon }) => inTile(lat, lon));
  const around = await tilesAround(options.lat, options.lon, radiusM);
  const tileParts = new Map(around.map(t => [tileKey(t.x, t.y), t.parts]));
  const tileFailed = around.some(t => !t.parts);
  const partsAt = (i: number) => tileParts.get(tileKey(cells[i]!.x, cells[i]!.y)) ?? null;
  const over = cells.map((cell, i) => overIn(partsAt(i) ?? [], cell.px, cell.py, true));
  const half = radiusM / (count - 1);
  const runs = new Map<string, { props: AreaProps; fromM: number; toM: number }[]>();
  const add = (props: AreaProps, fromM: number, toM: number) => {
    const own = runs.get(props.id) ?? [], last = own.at(-1);
    if (last && fromM - last.toM <= JOIN_M) last.toM = Math.max(last.toM, toM);
    else own.push({ props, fromM, toM });
    runs.set(props.id, own);
  };
  over.forEach((list, i) => {
    const atM = samples[i]!.offsetM;
    for (const props of list) add(props, Math.max(-radiusM, atM - half), Math.min(radiusM, atM + half));
    const a = partsAt(i), b = i + 1 < count ? partsAt(i + 1) : null;
    if (a && b) for (const props of airspaceBetween(cells[i]!, a, [samples[i]!, samples[i + 1]!], list, over[i + 1]!, true)) add(props, atM, samples[i + 1]!.offsetM);
  });
  const groundM = options.groundM, gn = groundM?.length ?? 0, gStep = gn > 1 ? (2 * radiusM) / (gn - 1) : 0;
  const resolve = (limit: AirspaceLimit, ceil: boolean, g: number | null) => {
    if (limit.u === 'UNL' || (!ceil && isSurface(limit))) return { m: null, miss: false };
    if (limit.u === 'FL') return { m: (options.levels?.length ? flightLevelM(options.levels, limit.v) : null) ?? (ceil ? ceilingHighM(limit, 0) : floorLowM(limit)), miss: false };
    if (limit.d === 'GND') return g === null ? { m: null, miss: true } : { m: limitMetres(limit) + g, miss: false };
    return { m: limitMetres(limit), miss: false };
  };
  const shelves: SliceShelf[] = [...runs.values()].flat().map(({ props, fromM, toM }) => {
    const { floor, ceiling } = limits(props);
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < gn; i++) {
      const atM = gn > 1 ? -radiusM + gStep * i : 0;
      if (atM < fromM - gStep) continue;
      if (atM > toM + gStep) break;
      const g = groundM![i]!;
      if (Number.isFinite(g)) { low = Math.min(low, g); high = Math.max(high, g); }
    }
    const fl = resolve(floor, false, Number.isFinite(low) ? low : null);
    const cl = resolve(ceiling, true, Number.isFinite(high) ? high : null);
    const equipment: SliceShelf['equipment'] = props.e === 5 ? 'TMZ' : props.e === 6 ? 'RMZ' : undefined;
    return {
      id: props.id, kind: props.k, cls: props.c, ...(equipment ? { equipment } : {}),
      name: props.n || props.s, shortName: props.s || props.n, limitsText: `${limitText(floor)}–${limitText(ceiling)}`,
      fromM, toM, floorM: fl.m, ceilingM: cl.m,
      lateralDistM: fromM <= 0 && toM >= 0 ? 0 : Math.min(Math.abs(fromM), Math.abs(toM)),
      ...(fl.miss || cl.miss ? { terrainMissing: true } : {})
    };
  }).sort((a, b) => SLICE_ORDER[a.kind] - SLICE_ORDER[b.kind] || (a.floorM ?? 0) - (b.floorM ?? 0));

  const kmPerUnit = metresPerTileUnit(options.lat) / 1000, rUnits = (radiusM / 1000) / Math.max(1e-6, kmPerUnit);
  const byId = new Map<string, { kind: AreaProps['k']; rings: [number, number][][] }>();
  for (const { cx, cy, parts } of around) {
    if (!parts) continue;
    for (const { box, props, rings } of parts) {
      if (cx + rUnits < box[0] || cx - rUnits > box[2] || cy + rUnits < box[1] || cy - rUnits > box[3]) continue;
      let entry = byId.get(props.id);
      if (!entry) { entry = { kind: props.k, rings: [] }; byId.set(props.id, entry); }
      for (const ring of rings) {
        const pts: [number, number][] = [];
        let lx = Infinity, ly = Infinity;
        for (const pt of ring) {
          const ex = (pt.x - cx) * kmPerUnit, ny = (cy - pt.y) * kmPerUnit;
          if (!pts.length || (ex - lx) ** 2 + (ny - ly) ** 2 >= 0.12) { pts.push([Math.round(ex * 10) / 10, Math.round(ny * 10) / 10]); lx = ex; ly = ny; }
        }
        if (pts.length >= 3) entry.rings.push(pts);
      }
    }
  }
  const footprints: CompassPolygon[] = [...byId.entries()].map(([id, v]) => ({ id, ...v })).sort((a, b) => SLICE_ORDER[a.kind] - SLICE_ORDER[b.kind]);
  return { radiusM, azimuthDeg, shelves, footprints, tileFailed };
}
