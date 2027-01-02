import { HOUR_MS } from '@av/contracts/time';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { PointFrame } from '@av/client';
import { expireDecisions, mergeDecision, type Decision, type Decisions } from '@av/client/rollback';
import type { Site } from '@av/client/sites';
import type { GeographicBounds } from '@av/contracts/geometry';
import { apiOriginAliases } from '@av/contracts/paths';
import { pointKey } from './ids';
export { pointKey } from './ids';
import { MISS_HEADER, PACK_DATABASE } from './reply';
import { SITE_TILES } from '@av/client/site-version';

/** Forecast chunk, route-block, and point classes whose absence leaves a stored build incomplete. */
type PackMissingClass = 'lift' | 'fine' | 'overview' | 'field' | 'wind' | 'route' | 'points';
/** Unresolved keys by class on a stored build; omitted when complete. */
export type PackBuildMissing = Readonly<Partial<Record<PackMissingClass, readonly string[]>>>;

/** Capped route-pack day horizon when a run's planned packs stop before its last local day. */
export interface RouteDays {
  readonly held: number;
  readonly total: number;
  /** Valid time of the first frame covered by held route packs when an overnight stub day was skipped. */
  readonly fromMs?: number;
  /** Valid time of the last frame covered by held route packs; omitted when `held === 0`. */
  readonly throughMs?: number;
}

/** Optional files of a held run still due for a later online sync, its XC tiles and the launch tiles of the area's launches; never withholds `whole` or build promotion. */
export interface PackOptionalPending {
  readonly xc?: boolean;
  readonly launches?: boolean;
}

/** A held run can have gaps (`missing`) when the pack has no complete fallback. */
export interface PackBuild {
  readonly model: string;
  readonly buildId: string;
  readonly cycle: string;
  /** Valid time of the run's last stored hour. */
  readonly throughMs: number;
  readonly held: boolean;
  /** When the run became held: of two runs of one cycle, the later one is the correction. */
  readonly heldAt?: number;
  /** Older clients counted unverified airspace, terrain and wind. Keep their files usable until a sync checks them. */
  readonly verified?: boolean;
  /** Required chunks, route blocks or points still to fetch. */
  readonly missing?: PackBuildMissing;
  /** The pre-move box (true), requested box (false), or an intervening edit whose shape was discarded. */
  readonly previous?: boolean | 'unknown';
  /** Set when the catalog listed this model unavailable and the device kept its last held run. */
  readonly retained?: boolean;
  /** Set when planned route packs were capped below the run's full local days. */
  readonly routeDays?: RouteDays;
  /** Optional best-effort artifacts still to top up when online. */
  readonly pendingOptional?: PackOptionalPending;
}

export const buildMissing = (build: Pick<PackBuild, 'missing'>): boolean =>
  Boolean(build.missing && Object.values(build.missing).some(keys => keys !== undefined && keys.length > 0));

/** The device keeps and draws a run through the hour after its last stored one, past the API's expiry. */
export const keptUntil = (build: Pick<PackBuild, 'throughMs'>): number => build.throughMs + HOUR_MS;
const live = (build: PackBuild, now: number): boolean => build.held && keptUntil(build) > now;

/**
 * A downloaded area. `builds` holds a model's held runs in the order they arrived, plus the run a refresh is
 * downloading beside them: an older run stays while the device serves it (`servedBuilds`).
 */
export interface Pack {
  readonly id: string;
  /** What the list calls it: the launch it holds, or the place it was framed over. */
  readonly name: string;
  readonly launch?: { readonly slug: string; readonly version: string; readonly site: Site };
  readonly bounds: GeographicBounds;
  /** Native wind boxes around saved launches or route turnpoints. */
  readonly detail: readonly GeographicBounds[];
  /** Point forecasts for saved, recent and manually added places and selected turnpoints. */
  readonly points?: readonly PackPoint[];
  /** Pins added by hand survive changes to recent launches. */
  readonly added?: readonly PackPoint[];
  /** The route a route's pack follows: the planner's data is held along it. */
  readonly line?: readonly PackPoint[];
  /** Set when the area changed since its runs were stored: they serve what they hold until the next sync fills the new area. */
  readonly moved?: boolean;
  /** The box those stored runs fill, kept while `moved` is set. The next finished sync drops it. */
  readonly covered?: GeographicBounds;
  /** Original polyline for coverage and offline profiles while the device still serves the old route. */
  readonly coveredLine?: readonly PackPoint[];
  /** Exact point keys of the previous route, including midpoints and turnpoints shared with launches. */
  readonly coveredPoints?: readonly string[];
  /** Set after a full sync. Moving the area or finding damaged terrain clears both whole and map. */
  readonly whole?: boolean;
  /** A checked sync missed a newly added point on a run that remains eligible as a fallback. */
  readonly pointTopUp?: boolean;
  /** Set when the area holds its basemap and terrain. These files do not expire. */
  readonly map?: boolean;
  /** Airspace release tag stored with this pack's assets; empty when built without airspace. */
  readonly airspaceTag?: string;
  /** Airspace tile format (`TILE_FORMAT`) stored with this pack's assets. */
  readonly airspaceFormat?: number;
  /** Site tiles version stored with this pack's assets. */
  readonly siteVersion?: string;
  readonly createdAt: number;
  /** When a sync last finished with every held model available in the catalog. */
  readonly syncedAt?: number;
  /** When a sync last checked the catalog and finished, including when an unavailable model kept an older run. */
  readonly checkedAt?: number;
  readonly builds: readonly PackBuild[];
}

/** A session snapshot. The served run can change on expiry without a storage event. */
export interface ListedPack extends Pack {
  readonly pointGaps?: ReadonlyMap<string, readonly string[]>;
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
  /** `catalog`: last catalog body. `withdrawn`: displaced build IDs and their last offline expiry. */
  meta: { key: string; value: string };
}
export type PackStore = IDBPDatabase<Schema>;

/** The device has no room for the pack. */
export class PackQuotaError extends Error { override name = 'PackQuotaError'; }

export const storageFull = (error: unknown) => error instanceof DOMException && error.name === 'QuotaExceededError';
export function quota(error: unknown): never {
  throw storageFull(error) ? new PackQuotaError('Storage is full') : error;
}

export { PACK_DATABASE };
/** Basemap, terrain, launch and font files of every pack, by URL. */
export const ASSET_CACHE = 'av-assets-v1';
/**
 * What a map file is stored and matched under: a basemap tile's address without its host's dated version
 * (`/planet/20261122_124456_pt/8/1/2.pbf`), so a new version neither misses the stored tile nor fetches it again.
 */
export const assetKey = (url: string): string => url.replace(/(\/planet\/)\d{8}_\w+\//, '$1');
/** Marks a stored response the worker serves only when the network does not answer. */
export const REVALIDATE_HEADER = 'x-av-revalidate';
/** The API's answer to a download, or a failure when the worker answered for it (a browser may not tell the worker a request was `no-store`). */
export const fromApi = (response: Response): Response => { if (response.headers.has(MISS_HEADER)) throw new TypeError('Failed to fetch'); return response; };
/** Geometry a download must still match when it writes the pack. */
export const areaKey = ({ bounds, detail, line }: Pick<Pack, 'bounds' | 'detail' | 'line'>): string => JSON.stringify([bounds, detail, line]);

/** Whether any held run on the pack was retained because its model was unavailable in the catalog. */
export const packRetained = (pack: Pick<Pack, 'builds'>): boolean =>
  pack.builds.some(build => build.held && Boolean(build.retained));

const buildStoredAt = (build: PackBuild, fallback: number): number => {
  if (build.heldAt) return build.heldAt;
  const cycleMs = Date.parse(build.cycle);
  return Number.isFinite(cycleMs) ? cycleMs : fallback;
};

/**
 * When what a pack holds was last known current. When any held run was retained because its model was unavailable,
 * the oldest retained run's time instead of the last check; otherwise the later of `syncedAt` and the newest held run,
 * or `createdAt` for older records. Null when it holds no run.
 */
export function packAsOf(pack: Pick<Pack, 'syncedAt' | 'createdAt' | 'builds'>): number | null {
  const held = pack.builds.filter(build => build.held);
  if (!held.length) return null;
  const retained = held.filter(build => build.retained);
  return retained.length
    ? Math.min(...retained.map(build => buildStoredAt(build, pack.createdAt)))
    : (Math.max(pack.syncedAt ?? 0, ...held.map(build => build.heldAt ?? 0)) || pack.createdAt);
}

/** Whether the pack's stored airspace and site asset generations match the current shell, which serves `airspaceTag`. */
export const packAssetsCurrent = (pack: Pick<Pack, 'airspaceTag' | 'siteVersion'>, airspaceTag: string): boolean =>
  (pack.airspaceTag ?? '') === airspaceTag && pack.siteVersion === SITE_TILES.version;

/** An intact forecast stays useful when a newer shell calls for fresh map assets. */
export const packHeld = (pack: Pick<Pack, 'whole' | 'moved' | 'builds'>, now: number): boolean =>
  !pack.moved && pack.whole !== false && pack.builds.some(build => live(build, now))
  && pack.builds.every(build => !live(build, now) || !buildMissing(build));

/**
 * Whether the pack holds everything its area needs (including current airspace and site asset generations)
 * and a run to draw. Earlier downloads need one check before they can be marked complete.
 * With `served` (`servedBuilds`), the run it draws must also be the one the device serves of each of its models: an area
 * framed while the others hold an older run waits until they catch up.
 */
export const packWhole = (pack: ListedPack, airspaceTag: string, now: number, served?: ReadonlyMap<string, string>): boolean =>
  packAssetsCurrent(pack, airspaceTag) && packHeld(pack, now)
  && !(served && pack.covered && servesPrevious(pack, served, now))
  && pack.builds.every(build => !live(build, now) || (
    served && served.get(build.model) !== build.buildId
      ? pack.builds.some(other => other.buildId === served.get(build.model) && live(other, now))
      : build.verified && !build.previous && !pack.pointGaps?.has(build.buildId)
  ));

/** A previous box can outlive its replacement. Older packs only recorded which run was newer. */
const servesPrevious = (pack: Pick<Pack, 'builds'>, served: ReadonlyMap<string, string>, now: number, model?: string | null): boolean => pack.builds.some(build => {
  if (!live(build, now) || (model != null && build.model !== model)) return false;
  const current = pack.builds.find(other => other.buildId === served.get(build.model) && live(other, now));
  if (current?.previous) return true;
  if (!current || current.buildId === build.buildId) return false;
  return build.cycle > current.cycle || (build.cycle === current.cycle && (build.heldAt ?? 0) > (current.heldAt ?? 0));
});

/**
 * The box whose stored run the device draws. A pack contributes coverage only when it holds the served run
 * for `model` (when provided) or for every live model on the pack. While a pack is `moved`, or it already holds
 * a later run than the one served, that box is `covered`. Once the served run is the newest it holds, the
 * current box draws.
 */
export function packCoverage(
  pack: Pick<Pack, 'covered' | 'bounds' | 'moved' | 'builds'>,
  served: ReadonlyMap<string, string>,
  now: number,
  model?: string | null
): GeographicBounds | null {
  const runs = pack.builds.filter(b => live(b, now) && (model == null || b.model === model));
  const active = runs.filter(b => b.buildId === served.get(b.model));
  if (!runs.length || !runs.every(b => active.some(a => a.model === b.model))) return null;
  if (active.some(b => b.previous === 'unknown')) return null;
  if (pack.moved) return active.every(b => b.previous === false) ? pack.bounds : pack.covered ?? null;
  if (active.some(b => b.previous) || (pack.covered && servesPrevious(pack, served, now, model))) return pack.covered ?? null;
  return pack.bounds;
}

/** Drops `covered` once the served run is the newest this pack holds, so a later refresh does not keep the pre-move box. */
function releaseCovered(pack: Pack, served: ReadonlyMap<string, string>, now: number): Pack {
  if (!pack.covered || pack.moved || pack.builds.some(b => b.previous) || servesPrevious(pack, served, now)) return pack;
  const { covered: _covered, coveredLine: _line, coveredPoints: _points, ...kept } = pack;
  return kept;
}
/** Empties every store: what the kill switch does, in the app and in the worker. */
export const clearPackStore = (db: PackStore): Promise<unknown> => Promise.all((['tiles', 'points', 'packs', 'meta'] as const).map(store => db.clear(store)));
/** Whether the pack holds its map. A pack from before `map` was recorded holds it where it counts as whole. */
export const packMap = (pack: Pick<Pack, 'map' | 'whole' | 'moved' | 'builds'>): boolean => pack.map ?? pack.whole ?? (!pack.moved && pack.builds.some(build => build.held));

/** A failed terrain repair leaves the area's previous vector coverage, assets and forecasts in place. */
export const packBasemap = (pack: Pack): boolean => packMap(pack) || (!pack.moved && pack.checkedAt !== undefined);
/** Whole responses of one build, by URL: its `latest`, layout, frame descriptors and point forecasts. */
export const buildCache = (buildId: string): string => `av-build-${buildId}`;

/** Look up a cached API URL, falling back to the other production API origin for pre-cutover packs. */
export async function matchApiCache(cache: Cache, url: string, options?: CacheQueryOptions): Promise<Response | undefined> {
  for (const candidate of apiOriginAliases(url)) {
    const hit = await cache.match(candidate, options);
    if (hit) return hit;
  }
  return undefined;
}

/** Opens the pack database. `closed` runs when the connection is given up, so the caller opens a new one for its next read. */
export const openPackStore = (closed: () => void = () => {}): Promise<PackStore> => openDB<Schema>(PACK_DATABASE, 1, {
  upgrade(db) {
    for (const store of ['tiles', 'points', 'meta'] as const) db.createObjectStore(store);
    db.createObjectStore('packs', { keyPath: 'id' });
  },
  // The kill switch deletes the database: let go of it.
  blocking(_current, _blocked, event) { (event.target as IDBDatabase).close(); closed(); },
  terminated: closed
});

/** Short-lived reads own a connection until their last operation settles. */
export async function withPackStore<T>(read: (db: PackStore) => Promise<T>): Promise<T> {
  const db = await openPackStore();
  try { return await read(db); }
  finally { db.close(); }
}

const through = (bytes: Uint8Array | ArrayBuffer, stream: CompressionStream | DecompressionStream): Promise<ArrayBuffer> =>
  new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer();
export const deflateRaw = (bytes: Uint8Array): Promise<ArrayBuffer> | null =>
  typeof CompressionStream === 'function' ? through(bytes, new CompressionStream('deflate-raw')) : null;

/** Chunks of one kind as the API sends them: `first`, `first + 1`, …, each `tileBytes` of `span`. `frame` is theirs when it is not the one the call names. */
interface TileSpan { readonly kind: string; readonly first: number; readonly span: Uint8Array; readonly tileBytes: number; readonly frame?: string }

/**
 * Stores `spans` of one frame, or each of its own, in one transaction. Map chunks are mostly empty cells and planes, so they are
 * deflated where the browser can. Update the caller's inventory only after commit. Returns the bytes stored.
 */
export async function writeFrame(db: PackStore, buildId: string, frame: string, spans: readonly TileSpan[], held?: Set<string>): Promise<number> {
  const tiles = await Promise.all(spans.flatMap(({ kind, first, span, tileBytes, frame: own = frame }) => {
    if (span.length % tileBytes) throw new RangeError('Span is not a whole number of chunks');
    return Array.from({ length: span.length / tileBytes }, async (_, index): Promise<{ key: [string, string, string, number]; tile: StoredTile }> => {
      const raw = span.subarray(index * tileBytes, (index + 1) * tileBytes), packed = deflateRaw(raw);
      return { key: [buildId, own, kind, first + index], tile: packed ? { bytes: await packed, rawBytes: tileBytes } : { bytes: raw.slice().buffer } };
    });
  }));
  const tx = db.transaction('tiles', 'readwrite');
  await Promise.all([...tiles.map(({ key, tile }) => tx.store.put(tile, key)), tx.done]);
  if (held) for (const { key: [, id, kind, slot] } of tiles) held.add(tileKey(id, kind, slot));
  return tiles.reduce((sum, { tile }) => sum + tile.bytes.byteLength, 0);
}
/** Stores one span: see `writeFrame`. */
export const writeTiles = (db: PackStore, buildId: string, frame: string, kind: string, first: number, span: Uint8Array, tileBytes: number): Promise<number> => writeFrame(db, buildId, frame, [{ kind, first, span, tileBytes }]);

/** The chunks `first`…`last` of `kind` joined as the API sends a span, or null unless every one is stored. */
export async function readTiles(db: PackStore, buildId: string, frame: string, kind: string, first: number, last: number): Promise<Uint8Array | null> {
  const stored = await db.getAll('tiles', IDBKeyRange.bound([buildId, frame, kind, first], [buildId, frame, kind, last]));
  if (stored.length !== last - first + 1) return null;
  let total = 0, offset = 0;
  const parts = await Promise.all(stored.map(async tile => {
    const part = new Uint8Array(tile.rawBytes === undefined ? tile.bytes : await through(tile.bytes, new DecompressionStream('deflate-raw')));
    total += part.length;
    return part;
  }));
  if (first === last) return parts[0]!;
  const out = new Uint8Array(total);
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

/** The stored chunks of a build, as `tileKey` names them, so a resumed download fetches the rest: one read for the whole run. */
export async function storedTiles(db: PackStore, buildId: string): Promise<Set<string>> {
  return new Set((await db.getAllKeys('tiles', IDBKeyRange.bound([buildId, '', '', 0], [`${buildId}\u0000`, '', '', 0], false, true))).map(key => tileKey(key[1], key[2], key[3])));
}
export const tileKey = (frame: string, kind: string, tile: number): string => `${frame}/${kind}/${tile}`;

/** Stores the frames of one point response of `route`, and the response around them. */
export async function writePoint(db: PackStore, buildId: string, route: PointRoute, point: PackPoint, body: { frames: ReadonlyArray<{ id: string }> }): Promise<void> {
  const { frames, ...rest } = body, key = pointKey(point), tx = db.transaction('points', 'readwrite');
  await Promise.all([tx.store.put(JSON.stringify(rest), [buildId, route, key, '']),
    ...frames.map(frame => tx.store.put(JSON.stringify(frame), [buildId, route, key, frame.id])), tx.done]);
}

/** Marks every point response of `point` stored, and tells whether it is: a download that stopped half way starts the point over. */
export const markPoint = async (db: PackStore, buildId: string, point: PackPoint): Promise<void> => { await db.put('points', '', [buildId, 'done', pointKey(point), '']); };
export interface PointIndex {
  getAllKeys(range: IDBKeyRange): Promise<Schema['points']['key'][]>;
}
/** Completion marks only, without reading any sample or profile payloads. */
export async function heldPointKeys(points: PointIndex, build: string): Promise<Set<string>> {
  const done = IDBKeyRange.bound([build, 'done', '', ''], [build, 'done', '\uffff', '']);
  return new Set((await points.getAllKeys(done)).map(key => key[2]));
}
export const hasPoint = async (db: PackStore, buildId: string, point: PackPoint): Promise<boolean> => await db.getKey('points', [buildId, 'done', pointKey(point), '']) !== undefined;

/**
 * The response of `route` for `point` with the frames `frames`, each reduced to `layers`, as the API
 * sends it; null unless every one of those frames is stored.
 */
export async function readPoint(db: PackStore, buildId: string, route: PointRoute, point: PackPoint, frames: readonly string[], layers: readonly string[]): Promise<string | null> {
  const key = pointKey(point), tx = db.transaction('points'), [rest, ...stored] = await Promise.all(['', ...frames].map(frame => tx.store.get([buildId, route, key, frame])));
  if (!rest) return null;
  const picked = [];
  for (const text of stored) {
    if (!text) return null;
    const frame = JSON.parse(text) as PointFrame, cells = frame.layers;
    frame.layers = {};
    for (const layer of layers) {
      if (Object.hasOwn(cells, layer)) frame.layers[layer] = cells[layer]!;
      else if (route === 'profile' && layer === 'visibility') {
        // Older packs lack visibility. All profile scalars share one native cell and coverage.
        const cell = Object.values(cells)[0];
        if (!cell) return null;
        frame.layers[layer] = { ...cell, value: null, support: 0, status: cell.status === 'outside-domain' ? cell.status : 'unavailable' };
      } else return null;
    }
    picked.push(frame);
  }
  return JSON.stringify({ ...JSON.parse(rest) as object, frames: picked });
}

/**
 * Pick one live, unblocked run per model. Prefer a complete run, then the run held by the most packs,
 * then the latest cycle and correction. An interrupted refresh can leave packs on different runs.
 */
export function servedBuilds(packs: readonly Pick<Pack, 'builds'>[], now: number, blocked?: ReadonlyMap<string, number>): Map<string, string> {
  /** Per model and build: `[cycle, packCount, firstHeldAt, complete]`. */
  const models = new Map<string, Map<string, [string, number, number, boolean]>>();
  for (const pack of packs) for (const build of pack.builds) {
    if (!live(build, now) || blocked?.has(build.buildId)) continue;
    let builds = models.get(build.model);
    if (!builds) models.set(build.model, builds = new Map());
    const entry = builds.get(build.buildId) ?? [build.cycle, 0, Infinity, true];
    entry[1]++; entry[2] = Math.min(entry[2], build.heldAt ?? 0);
    if (buildMissing(build)) entry[3] = false;
    builds.set(build.buildId, entry);
  }
  return new Map([...models].map(([model, builds]) => [
    model,
    [...builds].sort(([idA, a], [idB, b]) =>
      Number(b[3]) - Number(a[3])
      || b[1] - a[1]
      || (a[0] !== b[0] ? (a[0] < b[0] ? 1 : -1) : b[2] - a[2] || (idA < idB ? 1 : -1))
    )[0]![0]
  ]));
}

type Blocked = Pick<ReadonlySet<string>, 'size' | 'has'>;
const available = <T extends Pick<Pack, 'builds'>>(packs: readonly T[], blocked?: Blocked) =>
  blocked?.size ? packs.map(pack => ({ ...pack, builds: pack.builds.filter(build => !blocked.has(build.buildId)) })) : packs;

/** Withdrawals take effect on the worker and in open pack lists before the next sweep. */
export async function readPacks(db: PackStore) {
  const tx = db.transaction(['packs', 'meta']);
  const [packs, text] = await Promise.all([tx.objectStore('packs').getAll(), tx.objectStore('meta').get('withdrawn')]);
  return available(packs, withdrawn(text));
}

/**
 * Runs the worker answers for, by build id, and the run of each model the device serves at `now`.
 * Without a live held run, the first unexpired download in progress supplies the model's latest pointer.
 */
export function selectHeldBuilds<T extends Pick<Pack, 'builds'>>(packs: readonly T[], now = Date.now(), blocked?: Blocked) {
  packs = available(packs, blocked);
  const builds = new Map<string, PackBuild>(), latest = new Map<string, PackBuild>(), served = servedBuilds(packs, now);
  for (const pack of packs) for (const build of pack.builds) {
    const id = served.get(build.model);
    if (!(build.held ? live(build, now) : !id && build.throughMs > now)) continue;
    builds.set(build.buildId, build);
    if (id ? id === build.buildId : !latest.has(build.model)) latest.set(build.model, build);
  }
  return { builds, latest, packs };
}

/**
 * Reads every pack from `db` and selects the live runs (`selectHeldBuilds`), keeping each pack's build list
 * so the worker can reselect in memory when a served run expires.
 */
export async function heldBuilds(db: PackStore, now = Date.now()) {
  return selectHeldBuilds(await readPacks(db), now);
}

/** A rollback outlives the API pointer that reported it, including an interrupted replacement. */
export const withdrawn = (text?: string): Map<string, number> => new Map(JSON.parse(text ?? '[]'));

/** Read positive decisions first. A legacy writer can replace any blocked tuple with its first two fields. */
function decisionsOf(positive = '[]', negative = '[]'): Decisions {
  const state: Decisions = new Map();
  for (const d of [...JSON.parse(positive), ...JSON.parse(negative)] as Decision[]) state.set(d[0], d);
  return state;
}

export async function deviceDecisions(db: PackStore) {
  const tx = db.transaction('meta');
  const [positive, negative] = await Promise.all([tx.store.get('activated'), tx.store.get('withdrawn')]);
  const decisions = decisionsOf(positive, negative);
  // Legacy tuples omitted the replacement ID. The saved catalog can identify that target only.
  if ([...decisions.values()].some(d => !d[4])) {
    const catalog = await tx.store.get('catalog');
    if (!catalog) return decisions.values();
    let parsed: unknown;
    try { parsed = JSON.parse(catalog); } catch { return decisions.values(); }
    const models = parsed && typeof parsed === 'object' ? (parsed as { models?: unknown }).models : undefined;
    if (!Array.isArray(models)) return decisions.values();
    for (const d of decisions.values()) if (!d[4]) {
      const target = models.find((row: { rolledBackFrom?: unknown; latestBuildId?: unknown }) =>
        Array.isArray(row?.rolledBackFrom) && row.rolledBackFrom.includes(d[0]))?.latestBuildId;
      if (typeof target === 'string' && target && target !== d[0]) d[4] = target;
    }
  }
  return decisions.values();
}

/** A foreign build invalidates both sides of its rollback. */
export function boundDecisions(packs: readonly Pick<Pack, 'builds'>[], changes: Decision[]) {
  const foreign = new Set<string | undefined>();
  for (const [id, , model, , target] of changes) {
    if (packs.some(p => p.builds.some(b => (id === b.buildId || target === b.buildId) && b.model !== model))) foreign.add(target);
  }
  return foreign.size ? changes.filter(d => !foreign.has(d[4])) : changes;
}

/** The worker and downloader reconcile discoveries against the same committed registry. */
export async function withdrawHeld(db: PackStore, now: number, changes?: Decision[],
  trim?: (packs: Pack[], blocked: Map<string, number>, put: (pack: Pack) => Promise<string>) => Promise<void>) {
  const tx = db.transaction(['packs', 'meta'], changes ? 'readwrite' : 'readonly');
  const store = tx.objectStore('packs'), meta = tx.objectStore('meta');
  try {
    const [packs, positive, negative] = await Promise.all([store.getAll(), meta.get('activated'), meta.get('withdrawn')]);
    const decisions = decisionsOf(positive, negative);
    expireDecisions(decisions, now);
    let changed = false;
    if (changes) {
      for (const d of boundDecisions(packs, changes)) {
        const [id, until, , order] = d;
        if (until <= now) continue;
        if (!order) {
          const expiry = Math.max(...packs.flatMap(p => p.builds.filter(b => b.buildId === id).map(keptUntil)));
          if (expiry > now) d[1] = expiry;
        }
        mergeDecision(decisions, d);
      }
      const active: Decision[] = [], blocked: Decision[] = [];
      for (const d of decisions.values()) (d[0] === d[4] ? active : blocked).push(d);
      const write = async (key: string, rows: Decision[], previous?: string) => {
        const text = JSON.stringify(rows);
        if (text !== (previous ?? '[]')) { await meta.put!(text, key); changed = true; }
      };
      await write('withdrawn', blocked, negative);
      await write('activated', active, positive);
      await trim?.(packs, new Map(blocked.map(([id, until]) => [id, until])), pack => store.put!(pack));
    }
    await tx.done;
    return { packs, decisions, changed };
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted */ }
    await tx.done.catch(() => {});
    throw error;
  }
}

export async function trimPacks(db: PackStore, now: number, changes: Decision[] = [], announce?: () => void): Promise<Pack[]> {
  const result = await withdrawHeld(db, now, changes, async (packs, blocked, put) => {
    const served = servedBuilds(packs, now, blocked);
    for (const [i, pack] of packs.entries()) {
      const valid = pack.builds.filter(build => !blocked.has(build.buildId) && keptUntil(build) > now);
      const last = new Map(valid.filter(build => build.held).map(build => [build.model, build.buildId]));
      const builds = valid.filter(build => !build.held || build.buildId === served.get(build.model) || build.buildId === last.get(build.model));
      const next = releaseCovered(builds.length < pack.builds.length ? { ...pack, builds } : pack, served, now);
      if (next !== pack) {
        packs[i] = next;
        await put(next);
      }
    }
  });
  if (result.changed) announce?.();
  return result.packs;
}

/**
 * Drops from every pack its expired runs and the held runs it no longer needs (all but the one the device serves
 * and the last to arrive), then deletes the chunks and cached responses of every build no pack lists, unreferenced
 * point forecasts on surviving builds, and the basemap files once no pack is left. Runs after a refresh, a delete
 * and on open, so an interrupted change leaves nothing behind.
 */
export async function sweepPackStore(db: PackStore, storage: Pick<CacheStorage, 'keys' | 'delete'>, now = Date.now()): Promise<Pack[]> {
  const packs = await trimPacks(db, now);
  const listed = new Set(packs.flatMap(pack => pack.builds.map(build => build.buildId)));
  if (!packs.length) await storage.delete(ASSET_CACHE);
  const stored = new Set<string>();
  for (let cursor = await db.transaction('tiles').store.openKeyCursor(); cursor;) {
    const buildId = cursor.key[0];
    stored.add(buildId);
    // Skip to the first key of the next build.
    cursor = await cursor.continue([`${buildId}\u0000`, '', '', 0]);
  }
  for (const buildId of stored) if (!listed.has(buildId)) await db.delete('tiles', IDBKeyRange.bound([buildId, '', '', 0], [`${buildId}\u0000`, '', '', 0], false, true));
  // Keep the previous route's keys out of download planning until releaseCovered drops them.
  const activePoints = new Set(packs.flatMap(pack => [...(pack.coveredPoints ?? []), ...(pack.points ?? []).map(pointKey)]));
  const stalePoints: IDBKeyRange[] = [];
  for (let cursor = await db.transaction('points').store.openKeyCursor(); cursor;) {
    const [buildId, route, ptKey] = cursor.key;
    if (!listed.has(buildId)) {
      stalePoints.push(IDBKeyRange.bound([buildId, '', '', ''], [`${buildId}\u0000`, '', '', ''], false, true));
      cursor = await cursor.continue([`${buildId}\u0000`, '', '', '']);
    } else {
      if (!activePoints.has(ptKey)) stalePoints.push(IDBKeyRange.bound([buildId, route, ptKey, ''], [buildId, route, `${ptKey}\u0000`, ''], false, true));
      cursor = await cursor.continue([buildId, route, `${ptKey}\u0000`, '']);
    }
  }
  if (stalePoints.length) {
    const deleteTx = db.transaction('points', 'readwrite');
    await Promise.all([...stalePoints.map(range => deleteTx.store.delete(range)), deleteTx.done]);
  }
  const prefix = buildCache('');
  for (const name of await storage.keys()) if (name.startsWith(prefix) && !listed.has(name.slice(prefix.length))) await storage.delete(name);
  return packs;
}
