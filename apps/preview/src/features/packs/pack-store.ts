import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { GeographicBounds } from '@av/contracts/geometry';

/** One model's run inside a pack. The worker serves it once `held` is set, which happens when every map chunk is stored. */
export interface PackBuild {
  readonly model: string;
  readonly buildId: string;
  readonly cycle: string;
  readonly expiresAtMs: number;
  /** Valid time of the run's last stored hour. */
  readonly throughMs: number;
  readonly held: boolean;
}

/** A downloaded area. `builds` holds at most one held run per model, plus the run a refresh is downloading beside it. */
export interface Pack {
  readonly id: string;
  /** What the list calls it: the launch it holds, or the place it was framed over. */
  readonly name: string;
  readonly bounds: GeographicBounds;
  /** Areas that also hold native wind: saved launches. */
  readonly detail: readonly GeographicBounds[];
  /** Launches whose point forecasts the pack holds: the saved and lately opened ones inside it. */
  readonly points?: readonly PackPoint[];
  readonly createdAt: number;
  readonly builds: readonly PackBuild[];
}

/** A launch as the app asks the API for it: the request's own `lat` and `lon`. */
export interface PackPoint { readonly lat: number; readonly lon: number }
/** The point routes of a run the worker can answer from the device. */
export type PointRoute = 'sample' | 'profile';

/** A stored chunk: `bytes` deflated when `rawBytes` is set, as stored otherwise. */
interface StoredTile { readonly bytes: ArrayBuffer; readonly rawBytes?: number }

interface Schema extends DBSchema {
  /** Keyed `[buildId, frame, kind, tile]`. */
  tiles: { key: [string, string, string, number]; value: StoredTile };
  /**
   * A point response split by frame, keyed `[buildId, route, "lat,lon", frame]`: each frame object as JSON, and under
   * frame `""` the rest of the response. The worker joins the frames a request names.
   */
  points: { key: [string, string, string, string]; value: string };
  packs: { key: string; value: Pack };
  /** `catalog`: the last `/v1/catalog` body. */
  meta: { key: string; value: string };
}
export type PackStore = IDBPDatabase<Schema>;

export const PACK_DATABASE = 'av-packs';
/** Announces registry changes to the worker and other tabs. */
export const PACK_CHANNEL = 'av-packs';
/** Basemap, terrain, launch and font files of every pack, by URL. */
export const ASSET_CACHE = 'av-assets-v1';
/** Marks a stored response the worker serves only when the network does not answer. */
export const REVALIDATE_HEADER = 'x-av-revalidate';
/** Whole responses of one build, by URL: its `latest`, layout, frame descriptors and point forecasts. */
export const buildCache = (buildId: string): string => `av-build-${buildId}`;

export const openPackStore = (): Promise<PackStore> => openDB<Schema>(PACK_DATABASE, 2, {
  upgrade(db, from) {
    if (from < 1) {
      db.createObjectStore('tiles');
      db.createObjectStore('packs', { keyPath: 'id' });
      db.createObjectStore('meta');
    }
    db.createObjectStore('points');
  },
  // The kill switch deletes the database: let go of it.
  blocking(_current, _blocked, event) { (event.target as IDBDatabase).close(); }
});

const through = async (bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<ArrayBuffer> =>
  new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer();

/**
 * Stores the chunks `first`, `first + 1`, … of `kind`, each `tileBytes` of `span`. Map chunks are
 * mostly empty cells and planes, so they are deflated where the browser can. Returns the bytes stored.
 */
export async function writeTiles(db: PackStore, buildId: string, frame: string, kind: string, first: number, span: Uint8Array, tileBytes: number): Promise<number> {
  if (span.length % tileBytes) throw new RangeError('Span is not a whole number of chunks');
  const tiles = await Promise.all(Array.from({ length: span.length / tileBytes }, async (_, index): Promise<StoredTile> => {
    const raw = span.subarray(index * tileBytes, (index + 1) * tileBytes);
    return typeof CompressionStream === 'function' ? { bytes: await through(raw, new CompressionStream('deflate-raw')), rawBytes: tileBytes } : { bytes: raw.slice().buffer };
  }));
  const tx = db.transaction('tiles', 'readwrite');
  await Promise.all([...tiles.map((tile, index) => tx.store.put(tile, [buildId, frame, kind, first + index])), tx.done]);
  return tiles.reduce((sum, tile) => sum + tile.bytes.byteLength, 0);
}

/** The chunks `first`…`last` of `kind` joined as the API sends a span, or null unless every one is stored. */
export async function readTiles(db: PackStore, buildId: string, frame: string, kind: string, first: number, last: number): Promise<Uint8Array | null> {
  const stored = await db.getAll('tiles', IDBKeyRange.bound([buildId, frame, kind, first], [buildId, frame, kind, last]));
  if (stored.length !== last - first + 1) return null;
  const parts = await Promise.all(stored.map(async tile => new Uint8Array(tile.rawBytes === undefined ? tile.bytes : await through(new Uint8Array(tile.bytes), new DecompressionStream('deflate-raw')))));
  if (parts.length === 1) return parts[0]!;
  const span = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { span.set(part, offset); offset += part.length; }
  return span;
}

/** Which of the chunks `first`…`last` are stored, so a resumed download fetches the rest. */
export async function storedTiles(db: PackStore, buildId: string, frame: string, kind: string, first: number, last: number): Promise<Set<number>> {
  return new Set((await db.getAllKeys('tiles', IDBKeyRange.bound([buildId, frame, kind, first], [buildId, frame, kind, last]))).map(key => key[3]));
}

const at = (point: PackPoint): string => `${point.lat},${point.lon}`;

/** Stores the frames of one point response of `route`, and the response around them. */
export async function writePoint(db: PackStore, buildId: string, route: PointRoute, point: PackPoint, body: { frames: ReadonlyArray<{ id: string }> }): Promise<void> {
  const { frames, ...rest } = body, tx = db.transaction('points', 'readwrite');
  await Promise.all([tx.store.put(JSON.stringify(rest), [buildId, route, at(point), '']),
    ...frames.map(frame => tx.store.put(JSON.stringify(frame), [buildId, route, at(point), frame.id])), tx.done]);
}

/** Marks every point response of `point` stored, and tells whether it is: a download that stopped half way starts the point over. */
export const markPoint = async (db: PackStore, buildId: string, point: PackPoint): Promise<void> => { await db.put('points', '', [buildId, 'done', at(point), '']); };
export const hasPoint = async (db: PackStore, buildId: string, point: PackPoint): Promise<boolean> => await db.getKey('points', [buildId, 'done', at(point), '']) !== undefined;

/**
 * The response of `route` for `point` with the frames `frames`, each reduced to `layers`, as the API
 * sends it; null unless every one of those frames is stored.
 */
export async function readPoint(db: PackStore, buildId: string, route: PointRoute, point: PackPoint, frames: readonly string[], layers: readonly string[]): Promise<string | null> {
  const tx = db.transaction('points'), [rest, ...stored] = await Promise.all(['', ...frames].map(frame => tx.store.get([buildId, route, at(point), frame])));
  if (rest === undefined || stored.some(frame => frame === undefined)) return null;
  const picked = stored.map(text => {
    const frame = JSON.parse(text!) as { layers: Record<string, unknown> };
    return { ...frame, layers: Object.fromEntries(layers.map(layer => [layer, frame.layers[layer]])) };
  });
  if (picked.some(frame => Object.values(frame.layers).some(value => value === undefined))) return null;
  return JSON.stringify({ ...JSON.parse(rest) as object, frames: picked });
}

/** Held runs by build id, and each model's newest held run. */
export async function heldBuilds(db: PackStore, now = Date.now()): Promise<{ builds: Map<string, PackBuild>; latest: Map<string, PackBuild> }> {
  const builds = new Map<string, PackBuild>(), latest = new Map<string, PackBuild>();
  for (const pack of await db.getAll('packs')) for (const build of pack.builds) {
    if (!build.held || build.expiresAtMs <= now) continue;
    builds.set(build.buildId, build);
    const newest = latest.get(build.model);
    if (!newest || newest.cycle < build.cycle) latest.set(build.model, build);
  }
  return { builds, latest };
}

/**
 * Drops expired runs from every pack, then deletes the chunks and cached responses of every build
 * no pack lists. Runs after a refresh, a delete and on open, so an interrupted change leaves nothing behind.
 */
export async function sweepPackStore(db: PackStore, storage: Pick<CacheStorage, 'keys' | 'delete'>, now = Date.now()): Promise<void> {
  const listed = new Set<string>();
  for (const pack of await db.getAll('packs')) {
    const builds = pack.builds.filter(build => build.expiresAtMs > now);
    if (builds.length < pack.builds.length) await db.put('packs', { ...pack, builds });
    for (const build of builds) listed.add(build.buildId);
  }
  const stored = new Set<string>();
  for (let cursor = await db.transaction('tiles').store.openKeyCursor(); cursor;) {
    const buildId = cursor.key[0];
    stored.add(buildId);
    // Skip to the first key of the next build.
    cursor = await cursor.continue([`${buildId}\u0000`, '', '', 0]);
  }
  for (const buildId of stored) if (!listed.has(buildId)) await db.delete('tiles', IDBKeyRange.bound([buildId, '', '', 0], [`${buildId}\u0000`, '', '', 0], false, true));
  for (let cursor = await db.transaction('points').store.openKeyCursor(); cursor;) {
    const buildId = cursor.key[0];
    if (!listed.has(buildId)) await db.delete('points', IDBKeyRange.bound([buildId, '', '', ''], [`${buildId}\u0000`, '', '', ''], false, true));
    cursor = await db.transaction('points').store.openKeyCursor(IDBKeyRange.lowerBound([`${buildId}\u0000`, '', '', '']));
  }
  const prefix = buildCache('');
  for (const name of await storage.keys()) if (name.startsWith(prefix) && !listed.has(name.slice(prefix.length))) await storage.delete(name);
}
