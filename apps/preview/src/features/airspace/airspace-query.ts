import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { ChartAirspace } from '@av/windgram';
import type { RouteAirspace } from '@av/windgram/route-section';
import {
  ceilingHighM, floorLowM, isSurface, limitMetres, parseLimitKey, tagText, tileKey, TILE_EXTENT, TILE_ZOOM,
  type AirspaceLimit, type AreaProps
} from './airspace-format';
import { airspaceTile } from './airspace-tiles';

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
const nogo = (props: AreaProps) => props.k === 'nogo' || props.k === 'danger';

/** Airspace over the point for the Windgram, lowest floor first: flight levels drawn on each hour's pressure, AGL on the chart's ground. */
export async function airspaceAt(lat: number, lon: number): Promise<ChartAirspace[]> {
  const chartLimit = (limit: AirspaceLimit, high: boolean) => limit.u === 'UNL' ? null
    : limit.u === 'FL' ? { m: high ? ceilingHighM(limit, 0) : floorLowM(limit), fl: limit.v }
      : { m: limitMetres(limit), ...limit.d === 'GND' ? { agl: true } : {} };
  return (await airspaceOver(lat, lon)).sort((a, b) => a.lo - b.lo).map(props => {
    const { floor, ceiling } = limits(props);
    return { tag: tagText(props.s, props.c, floor, ceiling), nogo: nogo(props), floor: isSurface(floor) ? null : chartLimit(floor, false), ceiling: chartLimit(ceiling, true) };
  });
}

/**
 * Airspace along a route sampled at `samples`, one entry per stretch an airspace covers, reaching halfway to the
 * neighbouring samples. Limits are m MSL drawn at least as thick as the airspace: flight-level floors low and ceilings
 * high, AGL floors over the stretch's lowest ground and ceilings over its highest.
 */
export async function airspaceAlong(samples: readonly { readonly atM: number; readonly lat: number; readonly lon: number; readonly groundM: number }[]): Promise<RouteAirspace[]> {
  const over = await Promise.all(samples.map(sample => airspaceOver(sample.lat, sample.lon)));
  const open = new Map<string, { props: AreaProps; from: number; to: number; low: number; high: number }>(), stretches: RouteAirspace[] = [];
  const edge = (i: number, side: -1 | 1) => { const near = samples[i + side]; return near ? (samples[i]!.atM + near.atM) / 2 : samples[i]!.atM; };
  const close = (id: string) => {
    const { props, from, to, low, high } = open.get(id)!, { floor, ceiling } = limits(props);
    open.delete(id);
    stretches.push({
      tag: tagText(props.s, props.c, floor, ceiling), nogo: nogo(props), fromM: edge(from, -1), toM: edge(to, 1),
      floorM: isSurface(floor) ? null : floor.u !== 'UNL' && floor.u !== 'FL' && floor.d === 'GND' ? limitMetres(floor) + (Number.isFinite(low) ? low : 0) : floorLowM(floor),
      ceilingM: ceiling.u === 'UNL' || (ceiling.u !== 'FL' && ceiling.d === 'GND' && !Number.isFinite(high)) ? null : ceilingHighM(ceiling, high)
    });
  };
  over.forEach((list, i) => {
    const ids = new Set(list.map(props => props.id)), ground = samples[i]!.groundM;
    for (const id of [...open.keys()]) if (!ids.has(id)) close(id);
    for (const props of list) {
      const run = open.get(props.id) ?? { props, from: i, to: i, low: Infinity, high: -Infinity };
      if (Number.isFinite(ground)) { run.low = Math.min(run.low, ground); run.high = Math.max(run.high, ground); }
      open.set(props.id, { ...run, to: i });
    }
  });
  for (const id of [...open.keys()]) close(id);
  return stretches.sort((a, b) => a.fromM - b.fromM);
}
