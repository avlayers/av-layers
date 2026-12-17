// Builds the airspace map data from openAIP's per-country exports.
// Usage: pnpm airspace:build <export dir> <out dir> [previous out dir] [--accept-shrink]
//   export dir: <cc>.geojson files written by `pnpm airspace:fetch`
//   previous out dir: the last published build; the build fails when the data shrinks past `shrinkGuard`
//   --accept-shrink: publish a shrink a person has checked
// Writes <out dir>/tiles/7/<x>/<y>.pbf (layers `area` and `label`, contract in features/airspace/airspace-format.ts)
// with tiles/tiles.json (the tiles that exist, x * 128 + y), format (`TILE_FORMAT`),
// counts.json (kept airspaces per country), index.json (the next build's diff base), report.json (rejected and
// dropped records) and diff.md (rejected records, then added, removed and changed airspaces by name).
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import GeometryFactory from 'jsts/org/locationtech/jts/geom/GeometryFactory.js';
import Coordinate from 'jsts/org/locationtech/jts/geom/Coordinate.js';
import Location from 'jsts/org/locationtech/jts/geom/Location.js';
import GeoJSONReader from 'jsts/org/locationtech/jts/io/GeoJSONReader.js';
import GeoJSONWriter from 'jsts/org/locationtech/jts/io/GeoJSONWriter.js';
import IsValidOp from 'jsts/org/locationtech/jts/operation/valid/IsValidOp.js';
import BufferOp from 'jsts/org/locationtech/jts/operation/buffer/BufferOp.js';
import IndexedPointInAreaLocator from 'jsts/org/locationtech/jts/algorithm/locate/IndexedPointInAreaLocator.js';
import MaximumInscribedCircle from 'jsts/org/locationtech/jts/algorithm/construct/MaximumInscribedCircle.js';
import {
  airspaceKind, airspaceLimit, floorLowM, floorText, TILE_FORMAT, tileKey, icaoClass, nzLegacy, isSurface, labelPriority, limitKey, limitMetres, shortName,
  TILE_EXTENT, TILE_ZOOM, type AirspaceLimit, type AreaProps, type LabelProps
} from '../apps/preview/src/features/airspace/airspace-format';
import { SiteCatalog } from '../apps/preview/src/features/sites/site-catalog';

/** The openAIP fields the build reads. */
export interface OpenAipAirspace {
  _id: string;
  name: string;
  country: string;
  type: number;
  icaoClass: number;
  activity?: number;
  lowerLimit: { value: number; unit: number; referenceDatum: number };
  upperLimit: { value: number; unit: number; referenceDatum: number };
}

type Ring = [number, number][];
type Polygon = Ring[];
interface Feature<G, P> { type: 'Feature'; geometry: G; properties: P }
type PolygonGeometry = { type: 'Polygon'; coordinates: Polygon } | { type: 'MultiPolygon'; coordinates: Polygon[] };
type AreaFeature = Feature<{ type: 'Polygon'; coordinates: Polygon }, AreaProps>;
type LabelFeature = Feature<{ type: 'Point' | 'LineString'; coordinates: unknown }, LabelProps>;
interface Launch { lat: number; lon: number }

const M_PER_DEG = 111_195;
/** Parts smaller than this are slivers beside a larger part, m². A record that is all small keeps its parts. */
const MIN_PART_M2 = 10_000;
/** Inset of a label line: the smaller of this and a fifth of the part's mean width, m. */
const LABEL_INSET_M = 830;
/** A label line shorter than this can't hold a label at z10, m (about 200 px). */
const MIN_LABEL_LINE_M = 20_000;
/** Metres per pixel at z10 on the equator, where labels start. */
const LABEL_M_PER_PX = 156_543.034 / 2 ** 10;
/** Launch icon reach (hazard ring at z13 plus stroke), and label text height and width per character, px. */
const LAUNCH_REACH_PX = 19, LABEL_HALF_HEIGHT_PX = 7, LABEL_CHAR_PX = 6.6;
/** Countries with fewer airspaces than this are exempt from the per-country shrink rule. */
const SHRINK_MIN_COUNTRY = 20;
/** openAIP type 0 ("other"), and the name of a flight information region filed under it. */
const OTHER_TYPE = 0, FIR_NAME = /\b[FU]IR\s*$/i;

const factory = new GeometryFactory();
const reader = new GeoJSONReader(factory);
const writer = new GeoJSONWriter();
const round = (value: number) => Math.round(value * 1e5) / 1e5;

/** Projects lon/lat to metres on a plane tangent at (lon0, lat0), which is fine at airspace sizes. */
function projector(lon0: number, lat0: number) {
  const kx = Math.cos(lat0 * Math.PI / 180) * M_PER_DEG;
  return {
    to: ([lon, lat]: readonly number[]): [number, number] => [(lon! - lon0) * kx, (lat! - lat0) * M_PER_DEG],
    from: ([x, y]: readonly number[]): [number, number] => [round(x! / kx + lon0), round(y! / M_PER_DEG + lat0)]
  };
}

/** Shifts a polygon whose shell crosses the antimeridian so its longitudes, holes included, run on past ±180. */
function unwrap(polygon: Polygon): Polygon {
  const lons = (polygon[0] ?? []).map(point => point[0]);
  if (Math.max(...lons) - Math.min(...lons) <= 180) return polygon;
  return polygon.map(ring => ring.map(([lon, lat]) => [lon < 0 ? lon + 360 : lon, lat]));
}

type Outcome = { kept: AreaFeature[]; labels: LabelFeature[] } | { dropped: string } | { rejected: string };

/** Normalises one openAIP record into kept parts and their labels, or says why it is dropped (by rule) or rejected (bad data). */
export function normalise(record: OpenAipAirspace, geometry: PolygonGeometry, launches: readonly Launch[] = []): Outcome {
  let cls: string, floor: AirspaceLimit, ceiling: AirspaceLimit;
  let kind: ReturnType<typeof airspaceKind>;
  try {
    cls = icaoClass(record.icaoClass);
    kind = airspaceKind(record.type, cls, record.activity);
    floor = airspaceLimit(record.lowerLimit);
    ceiling = airspaceLimit(record.upperLimit);
  } catch (error) {
    return { rejected: (error as Error).message };
  }
  if (kind === 'drop') return { dropped: `type ${record.type} class ${cls || '-'}` };
  const name = record.name.replace(/\s+/g, ' ').trim();
  // A FIR or UIR filed as "other" with a class (COLOMBO FIR, class A SFC–FL460) would draw as one country-wide CTR.
  if (record.type === OTHER_TYPE && FIR_NAME.test(name)) return { dropped: 'type 0 FIR/UIR' };
  let equipment: AreaProps['e'] = record.type === 5 || record.type === 6 ? record.type : undefined;
  if (record.country === 'NZ' && record.type === OTHER_TYPE) {
    const nz = nzLegacy(name, cls);
    if (nz === 'cfz') return { dropped: 'NZ CFZ' };
    if (nz === 'mbz') { kind = 'radio'; cls = 'G'; equipment = 6; }
  }
  if (floor.u === 'UNL') return { rejected: 'floor UNL' };
  // A zero ceiling over a surface floor is an unfilled top (NOTAM areas): draw it unlimited.
  if (isSurface(floor) && ceiling.u !== 'UNL' && ceiling.u !== 'FL' && ceiling.v === 0) ceiling = { u: 'UNL' };
  // Only like datums compare; FL against feet MSL differs by the day's pressure.
  if ((ceiling.u !== 'UNL' && floor.d === ceiling.d || isSurface(floor)) && limitMetres(floor) >= limitMetres(ceiling)) {
    return { rejected: `floor ${limitKey(floor)} at or above ceiling ${limitKey(ceiling)}` };
  }
  const polygons = (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates).map(unwrap);
  const shell = polygons[0]?.[0] ?? [];
  if (shell.length < 4) return { rejected: 'empty geometry' };
  const plane = projector(shell.reduce((sum, point) => sum + point[0], 0) / shell.length, shell.reduce((sum, point) => sum + point[1], 0) / shell.length);
  const projected = reader.read({ type: 'MultiPolygon', coordinates: polygons.map(polygon => polygon.map(ring => ring.map(plane.to))) });
  let valid = projected;
  if (!IsValidOp.isValid(projected)) {
    valid = BufferOp.bufferOp(projected, 0);
    // A fix that moves more than 1% of the area is a guess: report it instead.
    if (Math.abs(valid.getArea() - projected.getArea()) > 0.01 * projected.getArea()) return { rejected: 'invalid geometry' };
  }
  const lo = Math.round(floorLowM(floor));
  const props: Omit<AreaProps, 'r'> = { id: record._id, k: kind, c: cls, s: shortName(record.type, name), n: name, f: limitKey(floor), t: limitKey(ceiling), lo };
  if (equipment) props.e = equipment;
  const labelProps: LabelProps = { k: kind, lab: floorText(floor, ceiling), lo, pri: labelPriority(kind, lo) };
  const kept: AreaFeature[] = [];
  const labels: LabelFeature[] = [];
  const parts = Array.from({ length: valid.getNumGeometries() }, (_, i) => valid.getGeometryN(i)).filter(part => part.getGeometryType() === 'Polygon');
  const largest = Math.max(0, ...parts.map(part => part.getArea()));
  for (const part of parts) {
    if (part.getArea() < Math.min(MIN_PART_M2, largest)) continue;
    const radius = MaximumInscribedCircle.getRadiusLine(part, 10);
    const rings = (writer.write(part) as { coordinates: number[][][] }).coordinates.map(ring => ring.map(plane.from));
    kept.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: rings }, properties: { ...props, r: Math.round(radius.getLength()) } });
    if (kind === 'notice') continue;
    const inner = BufferOp.bufferOp(part, -Math.min(LABEL_INSET_M, 0.4 * part.getArea() / part.getLength()));
    let lines = 0;
    for (let j = 0; j < inner.getNumGeometries(); j++) {
      const ring = (inner.getGeometryN(j) as unknown as { getExteriorRing?: () => { getLength(): number; getCoordinates(): { x: number; y: number }[] } }).getExteriorRing?.();
      if (!ring || ring.getLength() < MIN_LABEL_LINE_M) continue;
      labels.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: ring.getCoordinates().map(c => plane.from([c.x, c.y])) }, properties: labelProps });
      lines++;
    }
    if (!lines) {
      const centre = radius.getCoordinateN(0);
      labels.push(pointLabel([centre.x, centre.y], labelProps, launches, plane, new IndexedPointInAreaLocator(part)));
    }
  }
  if (!kept.length) return { rejected: 'empty geometry' };
  return { kept, labels };
}

/**
 * A point label at `at` (plane metres). Where a launch inside the area would sit under the label at z10, the label goes
 * on that launch with its text above the icon, so neither hides the other.
 */
function pointLabel(at: [number, number], props: LabelProps, launches: readonly Launch[], plane: ReturnType<typeof projector>,
  inside: IndexedPointInAreaLocator): LabelFeature {
  const lonLat = plane.from(at);
  const mPerPx = LABEL_M_PER_PX * Math.cos(lonLat[1] * Math.PI / 180);
  const halfW = (props.lab.length * LABEL_CHAR_PX / 2 + LAUNCH_REACH_PX) * mPerPx;
  const halfH = (LABEL_HALF_HEIGHT_PX + LAUNCH_REACH_PX) * mPerPx;
  let blocking: [number, number] | undefined, best = Infinity;
  for (const launch of launches) {
    const [x, y] = plane.to([launch.lon, launch.lat]);
    const dx = Math.abs(x - at[0]), dy = Math.abs(y - at[1]);
    if (dx < halfW && dy < halfH && dx + dy < best && inside.locate(new Coordinate(x, y)) === Location.INTERIOR) { best = dx + dy; blocking = [x, y]; }
  }
  if (!blocking) return { type: 'Feature', geometry: { type: 'Point', coordinates: lonLat }, properties: props };
  return { type: 'Feature', geometry: { type: 'Point', coordinates: plane.from(blocking) }, properties: { ...props, up: 1 } };
}

/** Kept airspaces per country. */
type Counts = Record<string, number>;

/**
 * Fails when the total drops more than 5%, a country with `SHRINK_MIN_COUNTRY` or more airspaces drops more than 20%, or
 * a country export the previous build read is gone (openAIP answers 404, which the fetch skips), however small.
 */
export function shrinkGuard(previous: Counts, next: Counts, exports?: { before: readonly string[]; now: readonly string[] }): string[] {
  const problems: string[] = [];
  for (const country of exports?.before ?? []) if (!exports!.now.includes(country)) problems.push(`${country} export missing`);
  const total = (counts: Counts) => Object.values(counts).reduce((sum, n) => sum + n, 0);
  if (total(next) < 0.95 * total(previous)) problems.push(`total ${total(previous)} → ${total(next)}`);
  for (const [country, before] of Object.entries(previous)) {
    const after = next[country] ?? 0;
    if (before >= SHRINK_MIN_COUNTRY && after < 0.8 * before) problems.push(`${country} ${before} → ${after}`);
  }
  return problems;
}

interface Rejected { id: string; country: string; name: string; reason: string }

const SEVERITY_RANK: Readonly<Record<string, number>> = { nogo: 0, ctl: 1, danger: 2, radio: 3, notice: 4 };
/** Sort rank so a higher-severity twin always claims a deduplicated geometry before a `notice` copy. */
function severityRank(record: OpenAipAirspace): number {
  try {
    return SEVERITY_RANK[airspaceKind(record.type, icaoClass(record.icaoClass), record.activity)] ?? 5;
  } catch {
    return 6;
  }
}

/** Normalises and dedupes every record, and returns the outputs in a fixed order. */
export function build(records: readonly { record: OpenAipAirspace; geometry: PolygonGeometry }[], launches: readonly Launch[] = []) {
  const areas: AreaFeature[] = [];
  const labels: LabelFeature[] = [];
  const counts: Counts = {};
  const rejected: Rejected[] = [];
  const dropped: Record<string, number> = {};
  // Every id visited and every copy kept; copies already counted as dropped (null) or rejected.
  const seen = new Set<string>(), reported = new Map<string, Rejected | null>();
  const ordered = [...records].sort((a, b) => severityRank(a.record) - severityRank(b.record) || a.record._id.localeCompare(b.record._id));
  for (const { record, geometry } of ordered) {
    // Border records come in both countries' exports, sometimes as copies under a new id. Only a kept record claims its
    // copy, and higher-severity records sort first, so a dropped, rejected, or notice twin can't hide a limiting one.
    const copy = `${record.type}|${JSON.stringify([record.lowerLimit, record.upperLimit])}|${JSON.stringify(geometry.coordinates)}`;
    if (seen.has(record._id) || seen.has(copy)) continue;
    seen.add(record._id);
    const outcome = normalise(record, geometry, launches);
    if ('dropped' in outcome) {
      if (!reported.has(copy)) dropped[outcome.dropped] = (dropped[outcome.dropped] ?? 0) + 1;
      reported.set(copy, reported.get(copy) ?? null);
      continue;
    }
    if ('rejected' in outcome) {
      if (reported.get(copy)) continue;
      const entry = { id: record._id, country: record.country, name: record.name, reason: outcome.rejected };
      reported.set(copy, entry);
      rejected.push(entry);
      continue;
    }
    seen.add(copy);
    // A copy rejected before this one was kept isn't a loss.
    const twin = reported.get(copy);
    if (twin) rejected.splice(rejected.indexOf(twin), 1);
    areas.push(...outcome.kept);
    labels.push(...outcome.labels);
    counts[record.country] = (counts[record.country] ?? 0) + 1;
  }
  return { areas, labels, counts: Object.fromEntries(Object.entries(counts).sort()), rejected, dropped: Object.fromEntries(Object.entries(dropped).sort()) };
}

/** Cuts areas and labels into MVT tiles at `TILE_ZOOM`, keyed `x/y`; fails if an area is missing from the tile under its first vertex. */
export function tiles(areas: readonly AreaFeature[], labels: readonly LabelFeature[]): Map<string, Uint8Array> {
  const options = { maxZoom: TILE_ZOOM, indexMaxZoom: TILE_ZOOM, indexMaxPoints: 0, tolerance: 1, extent: TILE_EXTENT, buffer: 64 };
  const areaIndex = new GeoJSONVT({ type: 'FeatureCollection', features: [...areas] } as unknown as GeoJSON.FeatureCollection, options);
  const labelIndex = new GeoJSONVT({ type: 'FeatureCollection', features: [...labels] } as unknown as GeoJSON.FeatureCollection, options);
  const n = 2 ** TILE_ZOOM;
  const out = new Map<string, Uint8Array>();
  const present = new Map<string, Set<unknown>>();
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) {
      const area = areaIndex.getTile(TILE_ZOOM, x, y), label = labelIndex.getTile(TILE_ZOOM, x, y);
      if (!area?.features.length && !label?.features.length) continue;
      present.set(`${x}/${y}`, new Set(area?.features.map(feature => feature.tags?.id)));
      out.set(`${x}/${y}`, fromGeojsonVt({ ...(area?.features.length ? { area } : {}), ...(label?.features.length ? { label } : {}) }, { version: 2, extent: TILE_EXTENT }));
    }
  }
  for (const feature of areas) {
    const [lon, lat] = feature.geometry.coordinates[0]![0]!;
    const x = ((Math.floor((lon + 180) / 360 * n) % n) + n) % n;
    const sin = Math.sin(lat * Math.PI / 180);
    const y = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n);
    if (!present.get(`${x}/${y}`)?.has(feature.properties.id)) throw new Error(`airspace ${feature.properties.id} ${feature.properties.n} is missing from tile ${x}/${y}`);
  }
  return out;
}

/** The next build's diff base: id → kind, class, short name, limits and a geometry hash. */
type AirspaceIndex = Record<string, string>;

export function airspaceIndex(areas: readonly AreaFeature[]): AirspaceIndex {
  const entries = new Map<string, { text: string; shape: ReturnType<typeof createHash> }>();
  for (const { properties: p, geometry } of areas) {
    const entry = entries.get(p.id) ?? { text: `${p.k} ${p.c || '-'} | ${p.s} | ${p.f} – ${p.t}`, shape: createHash('sha1') };
    entries.set(p.id, entry);
    entry.shape.update(JSON.stringify(geometry.coordinates));
  }
  return Object.fromEntries([...entries].map(([id, entry]) => [id, `${entry.text} | ${entry.shape.digest('hex').slice(0, 8)}`]).sort());
}

/** Added, removed and changed airspaces by name, for the release notes. */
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

/** Named launch positions from the flying-site search index. */
async function readLaunches(): Promise<Launch[]> {
  const catalog = new SiteCatalog(async url => JSON.parse(await readFile(join('apps/preview/public', url), 'utf8')) as unknown);
  await catalog.loadWorld();
  if (!catalog.worldLoaded) throw new Error('flying-site index did not load');
  return catalog.named().map(site => ({ lat: site.lat, lon: site.lon }));
}

async function main(dir: string, out: string, previous: string | undefined, acceptShrink: boolean) {
  const records: { record: OpenAipAirspace; geometry: PolygonGeometry }[] = [];
  const files = (await readdir(dir)).filter(name => name.endsWith('.geojson')).sort();
  for (const file of files) {
    const collection = JSON.parse(await readFile(join(dir, file), 'utf8')) as { features: { properties: OpenAipAirspace; geometry: PolygonGeometry }[] };
    for (const feature of collection.features) records.push({ record: feature.properties, geometry: feature.geometry });
  }
  const result = build(records, await readLaunches());
  const index = airspaceIndex(result.areas);
  let changes = 'First build';
  const exported = files.map(file => file.slice(0, -'.geojson'.length));
  if (previous) {
    // Builds before exports.json have none: the export check starts from the next build.
    const before = await readFile(join(previous, 'exports.json'), 'utf8').then(text => JSON.parse(text) as string[], () => undefined);
    const problems = shrinkGuard(JSON.parse(await readFile(join(previous, 'counts.json'), 'utf8')) as Counts, result.counts, before && { before, now: exported });
    if (problems.length && !acceptShrink) throw new Error(`airspace shrank: ${problems.join(', ')}`);
    changes = diff(JSON.parse(await readFile(join(previous, 'index.json'), 'utf8')) as AirspaceIndex, index);
  }
  const rejected = result.rejected.map(r => `! ${r.country} ${r.name}: ${r.reason}`).join('\n');
  const keys: number[] = [];
  for (const [key, bytes] of tiles(result.areas, result.labels)) {
    const path = join(out, 'tiles', String(TILE_ZOOM), `${key}.pbf`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    const [x, y] = key.split('/').map(Number) as [number, number];
    keys.push(tileKey(x, y));
  }
  // The app's index of tiles that exist (`airspace-layer.ts`).
  await writeFile(join(out, 'tiles', 'tiles.json'), JSON.stringify(keys.sort((a, b) => a - b)));
  await writeFile(join(out, 'format'), `${TILE_FORMAT}\n`);
  await writeFile(join(out, 'counts.json'), `${JSON.stringify(result.counts)}\n`);
  await writeFile(join(out, 'exports.json'), `${JSON.stringify(exported)}\n`);
  await writeFile(join(out, 'index.json'), `${JSON.stringify(index)}\n`);
  await writeFile(join(out, 'report.json'), `${JSON.stringify({ rejected: result.rejected, dropped: result.dropped }, null, 1)}\n`);
  await writeFile(join(out, 'diff.md'), `${result.rejected.length} rejected\n${rejected ? `${rejected}\n` : ''}\n${changes}\n`);
  console.log(`${result.areas.length} parts from ${Object.values(result.counts).reduce((a, b) => a + b, 0)} airspaces, ${result.labels.length} labels, ${result.rejected.length} rejected`);
}

if (import.meta.url === pathToFileURL(process.argv[1]!).href) {
  const args = process.argv.slice(2);
  const [dir, out, previous] = args.filter(arg => !arg.startsWith('--'));
  if (!dir || !out) { console.error('usage: pnpm airspace:build <export dir> <out dir> [previous out dir] [--accept-shrink]'); process.exit(2); }
  await main(dir, out, previous, args.includes('--accept-shrink'));
}
