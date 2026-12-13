import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { isNoGo, type ChartAirspace } from '@av/windgram/airspace';
import type { RouteAirspace } from '@av/windgram/route-section';
import {
  boxText, ceilingHighM, floorLowM, isSurface, limitMetres, parseLimitKey, tagText, tileKey, TILE_EXTENT, TILE_ZOOM,
  type AirspaceLimit, type AreaProps
} from './airspace-format';
import { airspaceTile } from './airspace-tiles';
import { pointAlong, type Turnpoint } from '../route/route-model';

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

/** A tile's drawn airspace parts (no MATZ), decoded once; the last few tiles stay cached. */
function partsIn(x: number, y: number): Promise<readonly Part[]> {
  const key = tileKey(x, y), cached = parts.get(key);
  if (cached) { parts.delete(key); parts.set(key, cached); return cached; }
  const loading = airspaceTile(x, y).then(bytes => {
    const layer = bytes && new VectorTile(new PbfReader(bytes)).layers.area;
    if (!layer) return [];
    return Array.from({ length: layer.length }, (_, i) => layer.feature(i))
      .filter(feature => feature.properties.k !== 'notice')
      .map(feature => ({ props: feature.properties as unknown as AreaProps, rings: feature.loadGeometry(), box: feature.bbox() as [number, number, number, number] }));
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
 * Airspace a segment between two route reads passes through without either read inside it (`skipA`, `skipB`): a corner or a
 * narrow strip between reads. Both ends are placed in the first read's tile (`tile`, its parts), whose buffer holds parts
 * reaching a read step past it.
 */
function airspaceBetween(tile: { x: number; y: number; px: number; py: number }, parts: readonly Part[], b: { lat: number; lon: number }, lonA: number, skipA: readonly AreaProps[], skipB: readonly AreaProps[]): AreaProps[] {
  if (Math.abs(b.lon - lonA) > 180) return [];
  const end = world(b.lat, b.lon), qx = (end.fx - tile.x) * TILE_EXTENT, qy = (end.fy - tile.y) * TILE_EXTENT, found: AreaProps[] = [];
  const loX = Math.min(tile.px, qx), hiX = Math.max(tile.px, qx), loY = Math.min(tile.py, qy), hiY = Math.max(tile.py, qy);
  for (const part of parts) {
    const { box, props } = part;
    if (hiX < box[0] || hiY < box[1] || loX > box[2] || loY > box[3]) continue;
    const id = props.id;
    if (!skipA.some(other => other.id === id) && !skipB.some(other => other.id === id) && !found.some(other => other.id === id) && crosses(part, tile.px, tile.py, qx, qy)) found.push(props);
  }
  return found;
}

/** Airspace over `point`, one per openAIP airspace. */
async function airspaceOver(lat: number, lon: number): Promise<AreaProps[]> {
  const { x, y, px, py } = inTile(lat, lon), seen = new Set<string>();
  return (await partsIn(x, y)).filter(part => contains(part, px, py) && !seen.has(part.props.id) && seen.add(part.props.id)).map(part => part.props);
}

const limits = (props: AreaProps) => ({ floor: parseLimitKey(props.f), ceiling: parseLimitKey(props.t) });

/** Airspace over the point for the Windgram, lowest floor first: flight levels drawn on each hour's pressure, AGL on the chart's ground. */
export async function airspaceAt(lat: number, lon: number): Promise<ChartAirspace[]> {
  const chartLimit = (limit: AirspaceLimit, high: boolean) => limit.u === 'UNL' ? null
    : limit.u === 'FL' ? { m: high ? ceilingHighM(limit, 0) : floorLowM(limit), fl: limit.v, text: boxText(limit) }
      : { m: limitMetres(limit), ...limit.d === 'GND' ? { agl: true } : {}, text: boxText(limit) };
  return (await airspaceOver(lat, lon)).sort((a, b) => a.lo - b.lo).map(props => {
    const { floor, ceiling } = limits(props);
    return { tag: tagText(props.s, props.c, floor, ceiling), kind: props.k as ChartAirspace['kind'], cls: props.c, floor: isSurface(floor) ? null : chartLimit(floor, false), ceiling: chartLimit(ceiling, true) };
  });
}

/** Route reads at least this often, m (at most `MAX_READS`); same-airspace stretches this close join. */
const READ_STEP_M = 100, MAX_READS = 4000, JOIN_M = 500;

/**
 * Airspace along a route, one entry per stretch an airspace covers, read every ~100 m so a small zone between ground
 * samples shows, and a zone the line only clips between two reads still counts over that span; a stretch reaches halfway to the neighbouring reads, and stretches of one airspace under 500 m apart
 * join. Limits are m MSL drawn at least as thick as the airspace: flight-level floors low and ceilings high, AGL floors
 * over the lowest ground sample in reach of the stretch and ceilings over the highest (open where none is known).
 */
export async function airspaceAlong(
  route: { readonly points: readonly Turnpoint[]; readonly cumulative: readonly number[] },
  { groundAt, ground }: { readonly groundAt: readonly number[]; readonly ground: ArrayLike<number> }
): Promise<RouteAirspace[]> {
  const length = route.cumulative.at(-1) ?? 0, count = Math.ceil(length / Math.max(READ_STEP_M, length / MAX_READS)) + 1;
  const reads = Array.from({ length: count }, (_, i) => length * i / Math.max(1, count - 1));
  const at = reads.map(atM => pointAlong(route.points, route.cumulative, atM));
  const over = await Promise.all(at.map(({ lat, lon }) => airspaceOver(lat, lon)));
  // Airspace crossed between two reads with neither inside: it covers the span between them. The reads loaded every tile.
  const cells = at.map(({ lat, lon }) => inTile(lat, lon));
  const tileParts = new Map(await Promise.all([...new Set(cells.map(cell => tileKey(cell.x, cell.y)))].map(async key => {
    const cell = cells.find(c => tileKey(c.x, c.y) === key)!;
    return [key, await partsIn(cell.x, cell.y)] as const;
  })));
  const between = at.slice(1).map((next, i) => airspaceBetween(cells[i]!, tileParts.get(tileKey(cells[i]!.x, cells[i]!.y))!, next, at[i]!.lon, over[i]!, over[i + 1]!));
  const half = (reads[1] ?? 0) / 2, groundStep = (groundAt[1] ?? 0) - (groundAt[0] ?? 0);
  const runs = new Map<string, { props: AreaProps; fromM: number; toM: number }[]>();
  const add = (props: AreaProps, fromM: number, toM: number) => {
    const own = runs.get(props.id) ?? [], last = own.at(-1);
    if (last && fromM - last.toM <= JOIN_M) last.toM = Math.max(last.toM, toM); else own.push({ props, fromM, toM });
    runs.set(props.id, own);
  };
  over.forEach((list, i) => {
    for (const props of list) add(props, Math.max(0, reads[i]! - half), Math.min(length, reads[i]! + half));
    for (const props of between[i] ?? []) add(props, reads[i]!, reads[i + 1]!);
  });
  const groundIn = (fromM: number, toM: number) => {
    const near = Array.from(ground).filter((m, i) => Number.isFinite(m) && groundAt[i]! >= fromM - groundStep && groundAt[i]! <= toM + groundStep);
    return { low: near.length ? Math.min(...near) : 0, high: near.length ? Math.max(...near) : null };
  };
  return [...runs.values()].flat().map(({ props, fromM, toM }) => {
    const { floor, ceiling } = limits(props), { low, high } = groundIn(fromM, toM);
    const agl = (limit: AirspaceLimit) => limit.u !== 'UNL' && limit.u !== 'FL' && limit.d === 'GND';
    return {
      tag: tagText(props.s, props.c, floor, ceiling), nogo: isNoGo({ kind: props.k as ChartAirspace['kind'] }), fromM, toM,
      floorM: isSurface(floor) ? null : agl(floor) ? limitMetres(floor) + low : floorLowM(floor),
      ceilingM: ceiling.u === 'UNL' || (agl(ceiling) && high === null) ? null : ceilingHighM(ceiling, high ?? 0)
    };
  }).sort((a, b) => a.fromM - b.fromM);
}
