import { MERCATOR_WORLD_M, AIRSPACE_M_PER_DEGREE } from '@av/contracts/geometry';
import { limitsFlight, type ChartAirspace } from '@av/windgram/airspace';
import type { RouteAirspace } from '@av/windgram/route-section';
import {
  ceilingHighM, limitText, floorLowM, floorText, isSurface, limitMetres, tileKey, TILE_EXTENT,
  type AirspaceLimit, type AreaProps
} from '@av/contracts/airspace';
import { airspaceTile, resetAirspacePresence } from './airspace-tiles';
import type { Turnpoint } from '@av/client/route/model';
import { contains, crossingLimits, decodeAirspaceParts, inTile, limits, overIn, routeCrossings, TILES, world, type Part } from '@av/client/route/airspace';
export { airspaceBetween, inTile, limits, overIn } from '@av/client/route/airspace';

export { flightLevelM, limitsFlight, UNKNOWN_AIRSPACE } from '@av/windgram/airspace';
export { ceilingHighM, floorLowM, isSurface, limitMetres, TILE_EXTENT } from '@av/contracts/airspace';

/** A limit as a chart's box prints it: feet bare, `FL125`, `1500 AGL`, `600m`, `SFC`, `UNL`. */
export const boxText = (limit: AirspaceLimit) => limitText(limit).replace(/^(\d+)ft/, '$1');

/** The one tag format of the charts: short name, class, and the floor (`floorText`): `CTR ANNECY D SFC–4000ft`. */
export const tagText = (short: string, cls: string, floor: AirspaceLimit, ceiling: AirspaceLimit) => [short, cls, floorText(floor, ceiling)].filter(Boolean).join(' ');

const CACHED = 16;
const parts = new Map<number, Promise<readonly Part[]>>();

/** A tile's airspace parts (including `notice`, excluding legacy NZ CFZ), decoded once; the last few tiles stay cached. */
function partsIn(x: number, y: number): Promise<readonly Part[]> {
  const key = tileKey(x, y), cached = parts.get(key);
  if (cached) { parts.delete(key); parts.set(key, cached); return cached; }
  const loading = airspaceTile(x, y).then(decodeAirspaceParts);
  loading.catch(() => parts.delete(key));
  parts.set(key, loading);
  if (parts.size > CACHED) parts.delete(parts.keys().next().value!);
  return loading;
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

/** Airspace over the point for the Windgram, lowest floor first: flight levels drawn on each hour's pressure, AGL on the chart's ground. */
export async function airspaceAt(lat: number, lon: number): Promise<ChartAirspace[]> {
  resetAirspacePresence();
  const chartLimit = (limit: AirspaceLimit, high: boolean) => limit.u === 'UNL' ? null
    : limit.u === 'FL' ? { m: high ? ceilingHighM(limit, 0) : floorLowM(limit), fl: limit.v, text: boxText(limit) }
      : { m: limitMetres(limit), ...limit.d === 'GND' ? { agl: true } : {}, text: boxText(limit) };
  return (await airspaceOver(lat, lon)).sort((a, b) => a.lo - b.lo).map(props => {
    const { floor, ceiling } = limits(props);
    return { ...identity(props, floor, ceiling), name: props.n || props.s, cls: props.c, floor: isSurface(floor) ? null : chartLimit(floor, false), ceiling: chartLimit(ceiling, true) };
  });
}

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
  const { runs, unknown } = await routeCrossings(route, partsIn);
  const groundStep = (groundAt[1] ?? 0) - (groundAt[0] ?? 0);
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
  const zones = runs.map(({ props, fromM, toM, spans }) => {
    const { low, high } = groundIn(fromM, toM), kind = props.k as ChartAirspace['kind'];
    const { floor, ceiling, missing, floorM, ceilingM } = crossingLimits(props, low, high);
    const area = identity(props, floor, ceiling);
    const tag = missing && !area.equipment && !isSurface(floor) ? `${area.tag}–${limitText(ceiling)}` : area.tag;
    return {
      ...area, tag, fromM, toM, ...spans.length > 1 ? { spans } : {},
      floorM, ceilingM,
      ...missing ? { terrainMissing: true } : {},
      ...floor.u === 'FL' ? { flFloor: true } : {},
      boxed: limitsFlight(kind, props.c, ceiling.u === 'UNL') && !missing
    };
  }).sort((a, b) => a.fromM - b.fromM);
  return { zones, unknown };
}

/** Metres per z7 tile unit at `lat` (Mercator scale). */
export const metresPerTileUnit = (lat: number) => MERCATOR_WORLD_M * Math.cos(lat * Math.PI / 180) / (TILES * TILE_EXTENT);

function pointToSegmentDistSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay, lenSq = dx * dx + dy * dy;
  const t = lenSq ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
  return (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
}

/** Loads all z7 tiles overlapping a `radiusM` square around `(lat, lon)`, with center coords in each tile. */
export async function tilesAround(lat: number, lon: number, radiusM: number) {
  resetAirspacePresence();
  const dLat = radiusM / AIRSPACE_M_PER_DEGREE, dLon = dLat / Math.max(0.05, Math.cos(lat * Math.PI / 180));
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

/** Shortest lateral distance (m) from `(lat, lon)` to any `ctl`, `nogo`, or `danger` polygon within `radiusM` (default 5 km), null when none, or undefined when a tile failed. */
export async function nearbyAirspaceDistanceM(lat: number, lon: number, radiusM = 5_000): Promise<number | null | undefined> {
  resetAirspacePresence();
  const mPerUnit = metresPerTileUnit(lat);
  if (!(mPerUnit > 0)) return null;
  const rUnits = radiusM / mPerUnit, rUnitsSq = rUnits * rUnits;
  let minSq = Infinity, failed = false;
  for (const { cx, cy, parts } of await tilesAround(lat, lon, radiusM)) {
    if (!parts) { failed = true; continue; }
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
  if (minSq <= rUnitsSq) return Math.sqrt(minSq) * mPerUnit;
  return failed ? undefined : null;
}
