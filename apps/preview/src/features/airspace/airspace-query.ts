import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { limitsFlight, type ChartAirspace } from '@av/windgram/airspace';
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

/** The tile under `lat`/`lon` and the point's place in it, tile units. */
function inTile(lat: number, lon: number) {
  const fx = (lon + 180) / 360 * TILES, sin = Math.sin(lat * Math.PI / 180);
  const fy = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * TILES;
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
 * samples shows; a stretch reaches halfway to the neighbouring reads, and stretches of one airspace under 500 m apart
 * join. Limits are m MSL drawn at least as thick as the airspace: flight-level floors low and ceilings high, AGL floors
 * over the lowest ground sample in reach of the stretch and ceilings over the highest (open where none is known).
 */
export async function airspaceAlong(
  route: { readonly points: readonly Turnpoint[]; readonly cumulative: readonly number[] },
  { groundAt, ground }: { readonly groundAt: readonly number[]; readonly ground: ArrayLike<number> }
): Promise<RouteAirspace[]> {
  const length = route.cumulative.at(-1) ?? 0, count = Math.ceil(length / Math.max(READ_STEP_M, length / MAX_READS)) + 1;
  const reads = Array.from({ length: count }, (_, i) => length * i / Math.max(1, count - 1));
  const over = await Promise.all(reads.map(atM => { const { lat, lon } = pointAlong(route.points, route.cumulative, atM); return airspaceOver(lat, lon); }));
  const half = (reads[1] ?? 0) / 2, groundStep = (groundAt[1] ?? 0) - (groundAt[0] ?? 0);
  const runs = new Map<string, { props: AreaProps; fromM: number; toM: number }[]>();
  over.forEach((list, i) => {
    for (const props of list) {
      const own = runs.get(props.id) ?? [], last = own.at(-1), fromM = Math.max(0, reads[i]! - half), toM = Math.min(length, reads[i]! + half);
      if (last && fromM - last.toM <= JOIN_M) last.toM = toM; else own.push({ props, fromM, toM });
      runs.set(props.id, own);
    }
  });
  const groundIn = (fromM: number, toM: number) => {
    const near = Array.from(ground).filter((m, i) => Number.isFinite(m) && groundAt[i]! >= fromM - groundStep && groundAt[i]! <= toM + groundStep);
    return { low: near.length ? Math.min(...near) : 0, high: near.length ? Math.max(...near) : null };
  };
  return [...runs.values()].flat().map(({ props, fromM, toM }) => {
    const { floor, ceiling } = limits(props), { low, high } = groundIn(fromM, toM), kind = props.k as ChartAirspace['kind'];
    const agl = (limit: AirspaceLimit) => limit.u !== 'UNL' && limit.u !== 'FL' && limit.d === 'GND', unknownTop = agl(ceiling) && high === null;
    return {
      tag: tagText(props.s, props.c, floor, ceiling), kind, fromM, toM,
      floorM: isSurface(floor) ? null : agl(floor) ? limitMetres(floor) + low : floorLowM(floor),
      ceilingM: unknownTop || ceiling.u === 'UNL' ? null : ceilingHighM(ceiling, high ?? 0),
      // An AGL top over unknown ground has no height to box.
      boxed: limitsFlight(kind, props.c, ceiling.u === 'UNL') && !unknownTop
    };
  }).sort((a, b) => a.fromM - b.fromM);
}
