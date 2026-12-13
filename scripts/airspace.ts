// Builds the airspace map data from OpenAIP's per-country exports.
// Usage: pnpm airspace:build <export dir> <out dir> [previous out dir]
//   export dir: <cc>.geojson files from https://storage.openaip.net/openaip-system-exports/<cc>_asp.geojson
//   previous out dir: the last published build; the build fails when the data shrinks past `shrinkGuard`
// Writes <out dir>/tiles/7/<x>/<y>.pbf (layers `area` and `label`, rules in features/airspace/airspace-format.ts),
// counts.json (kept airspaces per country), index.json (id → kind, short name, limits, for the next build's diff),
// report.json (rejected and dropped records) and diff.md (added, removed and changed airspaces by name).
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import GeoJSONVT from 'geojson-vt';
import vtpbf from 'vt-pbf';
import { pathToFileURL } from 'node:url';
import GeometryFactory from 'jsts/org/locationtech/jts/geom/GeometryFactory.js';
import GeoJSONReader from 'jsts/org/locationtech/jts/io/GeoJSONReader.js';
import GeoJSONWriter from 'jsts/org/locationtech/jts/io/GeoJSONWriter.js';
import IsValidOp from 'jsts/org/locationtech/jts/operation/valid/IsValidOp.js';
import BufferOp from 'jsts/org/locationtech/jts/operation/buffer/BufferOp.js';
import MaximumInscribedCircle from 'jsts/org/locationtech/jts/algorithm/construct/MaximumInscribedCircle.js';
import {
  airspaceKind, airspaceLimit, floorLowM, floorText, icaoClass, isSurface, labelPriority, shortName,
  type AirspaceKind, type AirspaceLimit
} from '../apps/preview/src/features/airspace/airspace-format';

/** The OpenAIP fields the build reads. */
export interface OpenAipAirspace {
  _id: string;
  name: string;
  country: string;
  type: number;
  icaoClass: number;
  lowerLimit: { value: number; unit: number; referenceDatum: number };
  upperLimit: { value: number; unit: number; referenceDatum: number };
}

type Ring = [number, number][];
type Polygon = Ring[];
interface Feature<G, P> { type: 'Feature'; geometry: G; properties: P }
type PolygonGeometry = { type: 'Polygon'; coordinates: Polygon } | { type: 'MultiPolygon'; coordinates: Polygon[] };

/** Tile properties of an airspace part. Limits are `limitKey` strings so the card and charts read them back as published. */
export interface AreaProps {
  /** OpenAIP `_id`. */
  id: string;
  k: AirspaceKind;
  /** ICAO class letter, or ''. */
  c: string;
  /** Short name (`shortName`) and full name. */
  s: string;
  n: string;
  /** Floor and ceiling (`limitKey`). */
  f: string;
  t: string;
  /** Conservative floor, metres above sea level (`floorLowM`). */
  lo: number;
  /** Radius of the largest circle inside the part, metres: caps the inner band on small parts. */
  r: number;
}

/** A label: along an inset line, or at a point. `up` 1 anchors the text above a launch that sits on the label. */
export interface LabelProps { k: AirspaceKind; lab: string; lo: number; pri: number; up?: 1 }

/** One launch, for keeping point labels clear of launch icons. */
export interface Launch { lat: number; lon: number }

export const limitKey = (limit: AirspaceLimit) => limit.u === 'UNL' ? 'UNL' : `${limit.v} ${limit.u} ${limit.d}`;

const M_PER_DEG = 111_195;
/** Parts smaller than this are slivers beside a larger part, m². A record that is all small keeps its largest part. */
const MIN_PART_M2 = 10_000;
/** Inset of a label line: the smaller of this and a fifth of the part's mean width, m. */
const LABEL_INSET_M = 830;
/** A label line shorter than this can't hold a label at z10, m (about 200 px). */
const MIN_LABEL_LINE_M = 20_000;
/** Map zoom where labels start, and metres per pixel there at the equator. */
const LABEL_ZOOM = 10;
const EQUATOR_M_PER_PX = 156_543.034 / 2 ** LABEL_ZOOM;
/** Launch icon reach (hazard ring at z13 plus stroke), and label text height and width per character, px. */
const LAUNCH_REACH_PX = 19, LABEL_HALF_HEIGHT_PX = 7, LABEL_CHAR_PX = 6.6;

/** Tiles: one zoom, overzoomed by the map; 8192 units hold about 19 m at the equator. */
export const TILE_ZOOM = 7, TILE_EXTENT = 8192;

const factory = new GeometryFactory();
const reader = new GeoJSONReader(factory);
const writer = new GeoJSONWriter();

/** Projects lon/lat to metres on a plane tangent at `lat0`, which is fine at airspace sizes. */
function projector(lon0: number, lat0: number) {
  const kx = Math.cos(lat0 * Math.PI / 180) * M_PER_DEG;
  return {
    to: ([lon, lat]: [number, number]): [number, number] => [(lon - lon0) * kx, (lat - lat0) * M_PER_DEG],
    from: ([x, y]: number[]): [number, number] => [round(x! / kx + lon0), round(y! / M_PER_DEG + lat0)]
  };
}

const round = (value: number) => Math.round(value * 1e5) / 1e5;

/** Shifts a ring that crosses the antimeridian so its longitudes run on past ±180. */
function unwrap(ring: Ring): Ring {
  const lons = ring.map(point => point[0]);
  if (Math.max(...lons) - Math.min(...lons) <= 180) return ring;
  return ring.map(([lon, lat]) => [lon < 0 ? lon + 360 : lon, lat]);
}

export type Outcome =
  | { kept: Feature<{ type: 'Polygon'; coordinates: Polygon }, AreaProps>[]; labels: Feature<unknown, LabelProps>[] }
  | { dropped: string }
  | { rejected: string };

/** Normalises one OpenAIP record into kept parts and their labels, or says why it is dropped (by rule) or rejected (bad data). */
export function normalise(record: OpenAipAirspace, geometry: PolygonGeometry, launches: readonly Launch[] = []): Outcome {
  let kind: AirspaceKind | 'drop', cls: string, floor: AirspaceLimit, ceiling: AirspaceLimit;
  try {
    cls = icaoClass(record.icaoClass);
    kind = airspaceKind(record.type, cls);
    floor = airspaceLimit(record.lowerLimit);
    ceiling = airspaceLimit(record.upperLimit);
  } catch (error) {
    return { rejected: (error as Error).message };
  }
  if (kind === 'drop') return { dropped: `type ${record.type} class ${cls || '-'}` };
  if (floor.u === 'UNL') return { rejected: 'floor UNL' };
  const lo = floorLowM(floor);
  const metres = (limit: AirspaceLimit) => limit.u === 'UNL' ? Infinity : limit.u === 'FL' ? limit.v * 30.48 : limit.u === 'ft' ? limit.v * 0.3048 : limit.v;
  // Only like datums compare; FL against feet MSL differs by the day's pressure.
  if ((ceiling.u === 'UNL' || floor.d === ceiling.d || isSurface(floor)) && metres(floor) >= metres(ceiling)) {
    return { rejected: `floor ${limitKey(floor)} at or above ceiling ${limitKey(ceiling)}` };
  }
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const ring0 = unwrap(polygons[0]?.[0] ?? []);
  if (ring0.length < 4) return { rejected: 'empty geometry' };
  const lon0 = ring0.reduce((sum, point) => sum + point[0], 0) / ring0.length;
  const lat0 = ring0.reduce((sum, point) => sum + point[1], 0) / ring0.length;
  const plane = projector(lon0, lat0);
  const projected = reader.read({ type: 'MultiPolygon', coordinates: polygons.map(polygon => polygon.map(ring => unwrap(ring).map(plane.to))) });
  let valid = projected;
  if (!IsValidOp.isValid(projected)) {
    valid = BufferOp.bufferOp(projected, 0);
    // A fix that moves more than 1% of the area is a guess: report it instead.
    if (Math.abs(valid.getArea() - projected.getArea()) > 0.01 * projected.getArea()) return { rejected: 'invalid geometry' };
  }
  const name = record.name.replace(/\s+/g, ' ').trim();
  const props = { id: record._id, k: kind, c: cls, s: shortName(record.type, name), n: name, f: limitKey(floor), t: limitKey(ceiling), lo: Math.round(lo) };
  const lab = floorText(floor, ceiling);
  const pri = labelPriority(kind, lo);
  const kept: Feature<{ type: 'Polygon'; coordinates: Polygon }, AreaProps>[] = [];
  const labels: Feature<unknown, LabelProps>[] = [];
  const toLonLat = (rings: number[][][]) => rings.map(ring => ring.map(plane.from));
  const parts = Array.from({ length: valid.getNumGeometries() }, (_, i) => valid.getGeometryN(i)).filter(part => part.getGeometryType() === 'Polygon');
  const largest = Math.max(0, ...parts.map(part => part.getArea()));
  for (const part of parts) {
    if (part.getArea() < Math.min(MIN_PART_M2, largest)) continue;
    const radius = MaximumInscribedCircle.getRadiusLine(part, 10);
    kept.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: toLonLat((writer.write(part) as { coordinates: number[][][] }).coordinates) as Polygon }, properties: { ...props, r: Math.round(radius.getLength()) } });
    if (kind === 'notice') continue;
    const labelProps: LabelProps = { k: kind, lab, lo: props.lo, pri };
    const inset = Math.min(LABEL_INSET_M, 0.2 * 2 * part.getArea() / part.getLength());
    const inner = BufferOp.bufferOp(part, -inset);
    let lines = 0;
    for (let j = 0; j < inner.getNumGeometries(); j++) {
      const ring = (inner.getGeometryN(j) as unknown as { getExteriorRing?: () => { getLength(): number; getCoordinates(): { x: number; y: number }[] } }).getExteriorRing?.();
      if (!ring || ring.getLength() < MIN_LABEL_LINE_M) continue;
      labels.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: ring.getCoordinates().map(c => plane.from([c.x, c.y])) }, properties: labelProps });
      lines++;
    }
    if (lines) continue;
    const centre = radius.getCoordinateN(0);
    labels.push(pointLabel(plane.from([centre.x, centre.y]), labelProps, launches));
  }
  if (!kept.length) return { rejected: 'empty geometry' };
  return { kept, labels };
}

/** A point label at `at`, or, where a launch icon would sit under it at z10, on that launch with the text above its icon. */
function pointLabel(at: [number, number], props: LabelProps, launches: readonly Launch[]): Feature<unknown, LabelProps> {
  const mPerPx = EQUATOR_M_PER_PX * Math.cos(at[1] * Math.PI / 180);
  const halfW = (props.lab.length * LABEL_CHAR_PX / 2 + LAUNCH_REACH_PX) * mPerPx;
  const halfH = (LABEL_HALF_HEIGHT_PX + LAUNCH_REACH_PX) * mPerPx;
  let blocking: Launch | undefined, best = Infinity;
  for (const launch of launches) {
    const dx = Math.abs(launch.lon - at[0]) * M_PER_DEG * Math.cos(at[1] * Math.PI / 180);
    const dy = Math.abs(launch.lat - at[1]) * M_PER_DEG;
    if (dx < halfW && dy < halfH && dx + dy < best) { best = dx + dy; blocking = launch; }
  }
  if (!blocking) return { type: 'Feature', geometry: { type: 'Point', coordinates: at }, properties: props };
  return { type: 'Feature', geometry: { type: 'Point', coordinates: [round(blocking.lon), round(blocking.lat)] }, properties: { ...props, up: 1 } };
}

/** Kept records per country, and the total. */
export type Counts = Record<string, number>;

/** Fails when the total drops more than 5%, or a country more than 20% or to zero, against the last published counts. */
export function shrinkGuard(previous: Counts, next: Counts): string[] {
  const problems: string[] = [];
  const total = (counts: Counts) => Object.values(counts).reduce((sum, n) => sum + n, 0);
  if (total(next) < 0.95 * total(previous)) problems.push(`total ${total(previous)} → ${total(next)}`);
  for (const [country, before] of Object.entries(previous)) {
    const after = next[country] ?? 0;
    if (after === 0 || after < 0.8 * before) problems.push(`${country} ${before} → ${after}`);
  }
  return problems;
}

/** Reads every export, normalises and dedupes, and returns the outputs in a fixed order. */
export function build(records: readonly { record: OpenAipAirspace; geometry: PolygonGeometry }[], launches: readonly Launch[] = []) {
  const areas: Feature<{ type: 'Polygon'; coordinates: Polygon }, AreaProps>[] = [];
  const labels: Feature<unknown, LabelProps>[] = [];
  const counts: Counts = {};
  const rejected: { id: string; country: string; name: string; reason: string }[] = [];
  const dropped: Record<string, number> = {};
  const seen = new Set<string>();
  const sorted = [...records].sort((a, b) => a.record._id.localeCompare(b.record._id));
  for (const { record, geometry } of sorted) {
    // Border records come in both countries' exports, sometimes as copies under a new id.
    const copy = `${record.type}|${JSON.stringify([record.lowerLimit, record.upperLimit])}|${JSON.stringify(geometry.coordinates)}`;
    if (seen.has(record._id) || seen.has(copy)) continue;
    seen.add(record._id).add(copy);
    const outcome = normalise(record, geometry, launches);
    if ('dropped' in outcome) { dropped[outcome.dropped] = (dropped[outcome.dropped] ?? 0) + 1; continue; }
    if ('rejected' in outcome) { rejected.push({ id: record._id, country: record.country, name: record.name, reason: outcome.rejected }); continue; }
    areas.push(...outcome.kept);
    labels.push(...outcome.labels);
    counts[record.country] = (counts[record.country] ?? 0) + 1;
  }
  return { areas, labels, counts: Object.fromEntries(Object.entries(counts).sort()), rejected, dropped: Object.fromEntries(Object.entries(dropped).sort()) };
}

type AreaFeature = Feature<{ type: 'Polygon'; coordinates: Polygon }, AreaProps>;

/** Cuts areas and labels into MVT tiles at `TILE_ZOOM`, keyed `x/y`; fails if any area is missing from the tile under its first vertex. */
export function tiles(areas: readonly AreaFeature[], labels: readonly Feature<unknown, LabelProps>[]): Map<string, Uint8Array> {
  const options = { maxZoom: TILE_ZOOM, indexMaxZoom: TILE_ZOOM, indexMaxPoints: 0, tolerance: 1, extent: TILE_EXTENT, buffer: 64 };
  const areaIndex = new GeoJSONVT({ type: 'FeatureCollection', features: areas }, options);
  const labelIndex = new GeoJSONVT({ type: 'FeatureCollection', features: labels }, options);
  const keys = new Set<string>();
  for (const index of [areaIndex, labelIndex]) {
    for (const tile of Object.values(index.tiles)) if (tile.z === TILE_ZOOM) keys.add(`${tile.x}/${tile.y}`);
  }
  const out = new Map<string, Uint8Array>();
  const present = new Map<string, Set<string>>();
  for (const key of [...keys].sort()) {
    const [x, y] = key.split('/').map(Number) as [number, number];
    const layers: Record<string, { features: { tags: Record<string, unknown> }[] }> = {};
    const area = areaIndex.getTile(TILE_ZOOM, x, y), label = labelIndex.getTile(TILE_ZOOM, x, y);
    if (area?.features.length) layers.area = area;
    if (label?.features.length) layers.label = label;
    if (!Object.keys(layers).length) continue;
    present.set(key, new Set(area?.features.map(feature => String(feature.tags.id)) ?? []));
    out.set(key, vtpbf.fromGeojsonVt(layers, { version: 2, extent: TILE_EXTENT }));
  }
  const n = 2 ** TILE_ZOOM;
  for (const feature of areas) {
    const [lon, lat] = feature.geometry.coordinates[0]![0]!;
    const x = Math.floor((lon + 180) / 360 * n);
    const sin = Math.sin(lat * Math.PI / 180);
    const y = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n);
    if (!present.get(`${((x % n) + n) % n}/${y}`)?.has(feature.properties.id)) throw new Error(`airspace ${feature.properties.id} ${feature.properties.n} is missing from tile ${x}/${y}`);
  }
  return out;
}

/** What the next build compares against: id → kind, short name, floor and ceiling. */
export type AirspaceIndex = Record<string, string>;

export function airspaceIndex(areas: readonly AreaFeature[]): AirspaceIndex {
  return Object.fromEntries(areas.map(({ properties: p }) => [p.id, `${p.k} | ${p.s} | ${p.f} – ${p.t}`]).sort());
}

/** Added, removed and changed airspaces by name, for the refresh summary. */
export function diff(before: AirspaceIndex, after: AirspaceIndex): string {
  const lines: string[] = [];
  for (const [id, now] of Object.entries(after)) {
    const was = before[id];
    if (was === undefined) lines.push(`+ ${now}`);
    else if (was !== now) lines.push(`~ ${was} → ${now}`);
  }
  for (const [id, was] of Object.entries(before)) if (!(id in after)) lines.push(`- ${was}`);
  return lines.length ? lines.join('\n') : 'No changes';
}

/** Launch positions from the flying-site search index (`pnpm sites:build`). */
async function readLaunches(): Promise<Launch[]> {
  const root = 'apps/preview/public/sites';
  const [version] = await readdir(root);
  const index = JSON.parse(await readFile(join(root, version!, 'index.json'), 'utf8')) as Record<string, { lat?: number[]; lon?: number[] } | undefined>;
  const launches: Launch[] = [];
  for (const source of ['pge', 'osm']) {
    const section = index[source];
    let lat = 0, lon = 0;
    section?.lat?.forEach((step, i) => { lat += step; lon += section.lon![i]!; launches.push({ lat: lat / 1e5, lon: lon / 1e5 }); });
  }
  return launches;
}

async function main(dir: string, out: string, previous?: string) {
  const records: { record: OpenAipAirspace; geometry: PolygonGeometry }[] = [];
  for (const file of (await readdir(dir)).filter(name => name.endsWith('.geojson')).sort()) {
    const collection = JSON.parse(await readFile(join(dir, file), 'utf8')) as { features: { properties: OpenAipAirspace; geometry: PolygonGeometry }[] };
    for (const feature of collection.features) records.push({ record: feature.properties, geometry: feature.geometry });
  }
  const result = build(records, await readLaunches());
  const index = airspaceIndex(result.areas);
  let changes = 'First build';
  if (previous) {
    const problems = shrinkGuard(JSON.parse(await readFile(join(previous, 'counts.json'), 'utf8')) as Counts, result.counts);
    if (problems.length) throw new Error(`airspace shrank: ${problems.join(', ')}`);
    changes = diff(JSON.parse(await readFile(join(previous, 'index.json'), 'utf8')) as AirspaceIndex, index);
  }
  for (const [key, bytes] of tiles(result.areas, result.labels)) {
    const path = join(out, 'tiles', String(TILE_ZOOM), `${key}.pbf`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  await writeFile(join(out, 'counts.json'), `${JSON.stringify(result.counts)}\n`);
  await writeFile(join(out, 'index.json'), `${JSON.stringify(index, null, 0)}\n`);
  await writeFile(join(out, 'report.json'), `${JSON.stringify({ rejected: result.rejected, dropped: result.dropped }, null, 1)}\n`);
  await writeFile(join(out, 'diff.md'), `${changes}\n`);
  console.log(`${result.areas.length} parts from ${Object.values(result.counts).reduce((a, b) => a + b, 0)} airspaces, ${result.labels.length} labels, ${result.rejected.length} rejected`);
}

if (import.meta.url === pathToFileURL(process.argv[1]!).href) {
  const [dir, out, previous] = process.argv.slice(2);
  if (!dir || !out) { console.error('usage: pnpm airspace:build <export dir> <out dir> [previous out dir]'); process.exit(2); }
  await main(dir, out, previous);
}
