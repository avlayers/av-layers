/** Read horizontal crossings from the route chart's openAIP vector tiles. */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { AIRSPACE_KINDS, ceilingHighM, floorLowM, isSurface, limitMetres, nzLegacy, parseLimitKey, tileKey, TILE_EXTENT, TILE_ZOOM, type AirspaceLimit, type AreaProps } from '@av/contracts/airspace';
import { pathBetween, pointAlong, type Turnpoint } from './model.ts';

/** One part of an airspace in its z7 tile: properties, rings and their bounds, tile units. */
export interface Part {
  readonly props: AreaProps;
  readonly rings: readonly (readonly { x: number; y: number }[])[];
  readonly box: readonly [number, number, number, number];
}

export const TILES = 2 ** TILE_ZOOM;

/** `lat`/`lon` in tiles at `TILE_ZOOM`, unclamped. */
export function world(lat: number, lon: number) {
  const sin = Math.sin(lat * Math.PI / 180);
  return { fx: (lon + 180) / 360 * TILES, fy: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * TILES };
}

/** The tile under `lat`/`lon` and the point's place in it, tile units (x wrapped modulo `TILES` for ±180°). */
export function inTile(lat: number, lon: number) {
  const { fx, fy } = world(lat, lon);
  const gx = Math.floor(fx), x = ((gx % TILES) + TILES) % TILES;
  const y = Math.min(TILES - 1, Math.max(0, Math.floor(fy)));
  return { x, y, px: (fx - gx) * TILE_EXTENT, py: (fy - y) * TILE_EXTENT };
}

export const limits = (props: AreaProps) => ({ floor: parseLimitKey(props.f), ceiling: parseLimitKey(props.t) });

/** Conservative MSL envelope of a crossing. An AGL edge needs the ground in reach of the stretch. */
export function crossingLimits(props: AreaProps, low: number | null, high: number | null) {
  const { floor, ceiling } = limits(props);
  const agl = (limit: AirspaceLimit) => limit.u !== 'UNL' && limit.u !== 'FL' && limit.d === 'GND';
  const unknownTop = agl(ceiling) && high === null, unknownFloor = agl(floor) && !isSurface(floor) && low === null;
  return {
    floor, ceiling, missing: unknownFloor || unknownTop,
    floorM: isSurface(floor) || unknownFloor ? null : agl(floor) ? limitMetres(floor) + (low ?? 0) : floorLowM(floor),
    ceilingM: unknownTop || ceiling.u === 'UNL' ? null : ceilingHighM(ceiling, high ?? 0)
  };
}

/** Decode one listed tile. Legacy NZ MBZ areas are radio zones and CFZ areas are omitted. */
export function decodeAirspaceParts(bytes: Uint8Array | ArrayBuffer | null): readonly Part[] {
  if (bytes === null) return [];
  const { area: layer, label } = new VectorTile(new PbfReader(bytes)).layers;
  if (!layer) {
    if (!label) throw new Error('Missing airspace layers');
    return [];
  }
  if (layer.extent !== TILE_EXTENT) throw new Error('Unexpected airspace extent');
  const out: Part[] = [];
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i), p = f.properties as unknown as AreaProps;
    if (f.type !== 3 || !p.id || typeof p.id !== 'string' || typeof p.n !== 'string' || typeof p.s !== 'string'
      || typeof p.c !== 'string' || !/^[A-G]?$/.test(p.c) || !AIRSPACE_KINDS.includes(p.k)
      || (p.e !== undefined && p.e !== 5 && p.e !== 6) || limits(p).floor.u === 'UNL') throw new Error('Invalid airspace polygon');
    const nz = p.k === 'ctl' ? nzLegacy(p.n, p.c) : null;
    if (nz === 'cfz') continue;
    if (nz) { p.k = 'radio'; p.c = 'G'; p.e = 6; }
    const box = f.bbox() as [number, number, number, number];
    if (box.some(value => !Number.isFinite(value) || value < -TILE_EXTENT || value > 2 * TILE_EXTENT)) throw new Error('Invalid airspace bounds');
    out.push({ props: p, rings: f.loadGeometry(), box });
  }
  return out;
}

/** Even-odd over every ring, so holes and multi-part features count right. */
export function contains({ rings, box }: Part, px: number, py: number): boolean {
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
export function airspaceBetween(tile: { x: number; y: number }, parts: readonly Part[], line: readonly { lat: number; lon: number }[], skipA: readonly AreaProps[], skipB: readonly AreaProps[], includeNotice = false): AreaProps[] {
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
export function overIn(parts: readonly Part[], px: number, py: number, includeNotice = false): AreaProps[] {
  const seen = new Set<string>();
  return parts.filter(part => (includeNotice || part.props.k !== 'notice') && contains(part, px, py) && !seen.has(part.props.id) && seen.add(part.props.id)).map(part => part.props);
}

/** Route reads at least this often, m (at most `MAX_READS`); same-airspace stretches this close join. */
const SPAN_EPSILON_M = 0.01;
const READ_STEP_M = 100, MAX_READS = 4000, JOIN_M = 500;

/** Stretches under each zone and missing tile spans, in metres from the start. Only display joins bridge small gaps. */
export async function routeCrossings(
  route: { readonly points: readonly Turnpoint[]; readonly cumulative: readonly number[] },
  partsIn: (x: number, y: number) => Promise<readonly Part[]>
) {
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
  const half = (reads[1] ?? 0) / 2;
  const unknown: [number, number][] = [];
  reads.forEach((atM, i) => {
    if (partsAt(i)) return;
    const fromM = Math.max(0, atM - half), toM = Math.min(length, atM + half), last = unknown.at(-1);
    if (last && fromM <= last[1] + SPAN_EPSILON_M) last[1] = toM; else unknown.push([fromM, toM]);
  });
  const runs = new Map<string, { props: AreaProps; fromM: number; toM: number; spans: [number, number][] }[]>();
  const add = (props: AreaProps, fromM: number, toM: number) => {
    const own = runs.get(props.id) ?? [], last = own.at(-1);
    if (last && fromM - last.toM <= JOIN_M && !unknown.some(([a, b]) => a < fromM && b > last.toM)) {
      last.toM = Math.max(last.toM, toM);
      const span = last.spans.at(-1)!;
      if (fromM <= span[1] + SPAN_EPSILON_M) span[1] = Math.max(span[1], toM); else last.spans.push([fromM, toM]);
    } else own.push({ props, fromM, toM, spans: [[fromM, toM]] });
    runs.set(props.id, own);
  };
  over.forEach((list, i) => {
    for (const props of list) add(props, Math.max(0, reads[i]! - half), Math.min(length, reads[i]! + half));
    for (const props of between[i] ?? []) add(props, reads[i]!, reads[i + 1]!);
  });
  return { runs: [...runs.values()].flat(), unknown };
}
