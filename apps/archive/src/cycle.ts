import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import pMap from 'p-map';
import * as z from 'zod';
import {
  manifestV5Schema,
  MAX_MANIFEST_BYTES,
  MAX_MANIFEST_JSON_TOKENS,
  modelIdSchema,
  normalizeLon,
  parseBoundedJson,
  prepareGridGeometry,
  type ManifestV5,
  type ModelId
} from '@av/contracts';
import { getProduct, MODEL_IDS, PRODUCTS, type Environment } from '@av/contracts/models';
import {
  advanceCompactionCheckpoint,
  DEFAULT_MAX_COMPACT_DAYS_PER_CYCLE,
  deferCompactionRecheck,
  initialCompactionDate,
  isValidUtcDateString,
  planCompactionDates,
  readCompactionCheckpoint
} from './compact-checkpoint.js';
import { compactPointGenerations, readLatestCompactionManifest } from './compact.js';
import {
  computeGenerationHash,
  extractBuildPoints,
  parseArchiveGenerationManifest,
  type RosterCoordinate
} from './extract.js';
import { archiveBuildGrid, gridArchiveKey } from './grids.js';
import { loadLaunchCoordinates } from './launches.js';
import { drainLedger, expiresSoon, type DrainLedgerResult } from './ledger.js';
import { extractBuildProfiles } from './profiles.js';
import {
  canonicalCoordE5,
  compileCoordinateId,
  compileRightsClearedRoster,
  compileSpatialCellId,
  loadLatestStationRoster,
  MAX_ROSTER_CONTAINER_ENTRIES,
  MAX_ROSTER_JSON_TOKENS,
  MAX_ROSTER_SNAPSHOT_BYTES
} from './roster.js';
import { sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const DEFAULT_WHOLE_SHARD_THRESHOLD_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_DURATION_MS = 35 * 60 * 1000;
const RECENT_LIVE_BUILD_WINDOW_MS = 5 * 86_400_000;
const COMPACT_DISCOVERY_CONCURRENCY = 8;

const environmentSchema = z.enum(['staging', 'production']);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

// Verified in-domain land probes matching `packages/contracts/config/models.json` coverage.probes.
const MODEL_LAND_PROBES: Readonly<Record<string, readonly [label: string, lat: number, lon: number]>> = {
  gfs: ['torrey_pines', 32.92, -117.24],
  'icon-eu': ['alps_chamonix', 45.9237, 6.8694],
  'icon-ch1': ['alps_fiesch', 46.4097, 8.1361],
  'icon-ch2': ['alps_fiesch', 46.4097, 8.1361],
  icon: ['queenstown_coronet_peak', -44.926, 168.736],
  rrfs: ['boulder', 40.015, -105.27],
  'av-wrf': ['yerevan', 40.179, 44.499],
  'wrf-va-1km': ['luray', 38.665, -78.459],
  'wrf-nz-alps-1p5km': ['omarama', -44.488, 169.968],
  hrdps: ['golden', 51.3, -116.96]
};

interface ArchivedRosterCoordinate extends RosterCoordinate {
  readonly spatialCellId: string;
}

const archivedRosterCoordinateSchema = z.strictObject({
  coordId: z.string().min(1),
  latE5: z.number().int().min(-9_000_000).max(9_000_000),
  lonE5: z.number().int().min(-18_000_000).max(18_000_000),
  spatialCellId: z.string().regex(/^[0-9a-f]{16}$/)
});

const archivedRosterCoordinatesSnapshotSchema = z.strictObject({
  version: z.literal(1),
  rosterHash: sha256Schema,
  coordinateCount: z.number().int().nonnegative(),
  coordinates: z.array(archivedRosterCoordinateSchema)
});

interface ArchivedRosterCoordinatesSnapshot {
  readonly version: 1;
  readonly rosterHash: string;
  readonly coordinateCount: number;
  readonly coordinates: readonly ArchivedRosterCoordinate[];
}

interface ArchivedRosterAttributionSnapshot {
  readonly version: 1;
  readonly rosterHash: string;
  readonly attributionHash: string;
  readonly sourceCounts: {
    readonly probes: number;
    readonly stations: number;
    readonly pge: number;
    readonly osm: number;
  };
  readonly sources: {
    readonly probes: readonly { readonly modelId: string; readonly label: string; readonly coordId: string }[];
    readonly stationCoordIds: readonly string[];
    readonly pgeCoordIds: readonly string[];
    readonly osmCoordIds: readonly string[];
  };
}

const archivedRosterAttributionSnapshotSchema = z.strictObject({
  version: z.literal(1),
  rosterHash: sha256Schema,
  attributionHash: sha256Schema,
  sourceCounts: z.strictObject({
    probes: z.number().int().nonnegative(),
    stations: z.number().int().nonnegative(),
    pge: z.number().int().nonnegative(),
    osm: z.number().int().nonnegative()
  }),
  sources: z.strictObject({
    probes: z.array(z.strictObject({
      modelId: z.string().min(1),
      label: z.string().min(1),
      coordId: z.string().min(1)
    })),
    stationCoordIds: z.array(z.string().min(1)),
    pgeCoordIds: z.array(z.string().min(1)),
    osmCoordIds: z.array(z.string().min(1))
  })
});

function verifyDecodedRosterAttribution(
  rawObj: unknown,
  expectedAttributionHash: string,
  sourceKey: string
): ArchivedRosterAttributionSnapshot {
  const parsed = archivedRosterAttributionSnapshotSchema.parse(rawObj);
  if (parsed.attributionHash !== expectedAttributionHash) {
    throw new Error(`Archived roster attribution hash mismatch at ${sourceKey}`);
  }
  const recomputedHash = sha256Hex(Buffer.from(JSON.stringify({
    rosterHash: parsed.rosterHash,
    sourceCounts: parsed.sourceCounts,
    sources: parsed.sources
  })));
  if (recomputedHash !== expectedAttributionHash) {
    throw new Error(`Archived roster attribution content digest mismatch at ${sourceKey}`);
  }
  return parsed;
}

function rosterCoordsKey(environment: Environment, rosterHash: string): string {
  environmentSchema.parse(environment);
  sha256Schema.parse(rosterHash);
  return `rosters/v1/${environment}/coords/${rosterHash}.json.zst`;
}

function rosterAttributionKey(environment: Environment, attributionHash: string): string {
  environmentSchema.parse(environment);
  sha256Schema.parse(attributionHash);
  return `rosters/v1/${environment}/attribution/${attributionHash}.json.zst`;
}

function verifyDecodedRosterCoordinates(
  rawObj: unknown,
  expectedRosterHash: string,
  sourceKey: string
): ArchivedRosterCoordinatesSnapshot {
  const parsed = archivedRosterCoordinatesSnapshotSchema.parse(rawObj);
  if (parsed.rosterHash !== expectedRosterHash || parsed.coordinateCount !== parsed.coordinates.length) {
    throw new Error(`Invalid archived roster coordinate snapshot at ${sourceKey}`);
  }
  const seen = new Set<string>();
  for (const c of parsed.coordinates) {
    if (seen.has(c.coordId)) {
      throw new Error(`Duplicate coordId in archived roster snapshot at ${sourceKey}: ${c.coordId}`);
    }
    seen.add(c.coordId);
    if (compileCoordinateId(c.latE5, c.lonE5) !== c.coordId || compileSpatialCellId(c.latE5, c.lonE5) !== c.spatialCellId) {
      throw new Error(`Corrupt coordinate ID or Morton cell in archived roster snapshot at ${sourceKey}: ${c.coordId}`);
    }
  }
  const actualHash = sha256Hex(Buffer.from(JSON.stringify(parsed.coordinates)));
  if (actualHash !== expectedRosterHash) {
    throw new Error(`Archived roster snapshot hash mismatch at ${sourceKey}`);
  }
  return parsed;
}

/** Read and cryptographically verify an immutable coordinate-only roster snapshot by `rosterHash`. */
export async function readArchivedRosterCoordinates(
  archiveStore: ArchiveReadStore,
  environment: Environment,
  rosterHash: string,
  signal?: AbortSignal
): Promise<ArchivedRosterCoordinatesSnapshot> {
  const key = rosterCoordsKey(environment, rosterHash);
  const obj = await archiveStore.get(key, undefined, MAX_ROSTER_SNAPSHOT_BYTES, signal);
  if (!obj) throw new Error(`Archived roster snapshot not found: ${key}`);
  const raw = zstdDecompressSync(obj.bytes, { maxOutputLength: MAX_ROSTER_SNAPSHOT_BYTES });
  const parsedJson = parseBoundedJson(raw, MAX_ROSTER_JSON_TOKENS, MAX_ROSTER_CONTAINER_ENTRIES);
  return verifyDecodedRosterCoordinates(parsedJson, rosterHash, key);
}

function isPreconditionFailed(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { name?: string; code?: string; status?: number; $metadata?: { httpStatusCode?: number } };
  return e.name === 'PreconditionFailed' || e.code === 'PreconditionFailed' || e.status === 412 || e.$metadata?.httpStatusCode === 412;
}

async function putZstdJsonVerifiedByContentHash(
  archiveStore: ArchiveWriteStore,
  key: string,
  payload: unknown,
  verifyExisting: () => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  const existingHead = await archiveStore.head(key, signal);
  if (existingHead) {
    await verifyExisting();
    return;
  }
  const compressed = new Uint8Array(zstdCompressSync(Buffer.from(JSON.stringify(payload), 'utf8')));
  try {
    await archiveStore.put(key, compressed, { ifNoneMatch: '*', signal }, 'application/zstd');
  } catch (error) {
    if (!isPreconditionFailed(error)) throw error;
    await verifyExisting();
  }
}

async function readPinnedSiteTilesVersion(sitesRootDir: string): Promise<string | null> {
  for (const path of ['../../../../packages/client/src/site-version.ts', '../../src/features/sites/site-tiles.ts']) {
    try {
      const text = await readFile(resolve(sitesRootDir, path), 'utf8');
      return /version:\s*'([a-f0-9]+)'/.exec(text)?.[1] ?? null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return null;
}

async function loadOptionalSitesIndexFromDir(sitesRootDir: string): Promise<unknown | null> {
  let entries;
  try {
    entries = await readdir(sitesRootDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const dirs = entries.filter(e => e.isDirectory()).map(e => e.name).sort();
  if (dirs.length === 0) return null;
  const pinnedVersion = await readPinnedSiteTilesVersion(sitesRootDir);
  let chosenDir: string;
  if (pinnedVersion && dirs.includes(pinnedVersion)) {
    chosenDir = pinnedVersion;
  } else if (dirs.length === 1) {
    chosenDir = dirs[0]!;
  } else {
    throw new Error(
      `Ambiguous site tile directories in ${sitesRootDir} (${dirs.join(', ')}) without matching SITE_TILES.version`
    );
  }
  const indexPath = join(sitesRootDir, chosenDir, 'index.json');
  let fileInfo;
  try {
    fileInfo = await stat(indexPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!fileInfo.isFile()) return null;
  if (fileInfo.size > MAX_ROSTER_SNAPSHOT_BYTES) {
    throw new Error(`Sites index exceeds ${MAX_ROSTER_SNAPSHOT_BYTES} bytes: ${indexPath}`);
  }
  const raw = await readFile(indexPath);
  return parseBoundedJson(raw, MAX_ROSTER_JSON_TOKENS, MAX_ROSTER_CONTAINER_ENTRIES);
}

async function compileAndPersistActiveRoster(options: {
  readonly archiveStore: ArchiveWriteStore;
  readonly environment: Environment;
  readonly includeLaunches?: boolean;
  readonly sitesRootDir?: string;
  readonly signal?: AbortSignal;
}): Promise<ArchivedRosterCoordinatesSnapshot> {
  const { archiveStore, environment, includeLaunches = true, sitesRootDir, signal } = options;
  environmentSchema.parse(environment);
  signal?.throwIfAborted();

  const coordMap = new Map<string, ArchivedRosterCoordinate>();
  const addCoord = (latE5: number, lonE5: number): ArchivedRosterCoordinate => {
    const coordId = compileCoordinateId(latE5, lonE5);
    const existing = coordMap.get(coordId);
    if (!existing) {
      const created = { coordId, latE5, lonE5, spatialCellId: compileSpatialCellId(latE5, lonE5) };
      coordMap.set(coordId, created);
      return created;
    }
    if (existing.latE5 !== latE5 || existing.lonE5 !== lonE5) {
      throw new Error(`64-bit coordId collision at ${coordId}: (${existing.latE5}, ${existing.lonE5}) vs (${latE5}, ${lonE5})`);
    }
    return existing;
  };

  // 1. Built-in verified land probes per configured model so the baseline roster always covers active domains.
  const probes: { modelId: string; label: string; coordId: string }[] = [];
  for (const product of PRODUCTS) {
    const known = MODEL_LAND_PROBES[product.modelId];
    let label: string;
    let probeLat: number;
    let probeLon: number;
    if (known) {
      [label, probeLat, probeLon] = known;
    } else {
      const midGeo = prepareGridGeometry(product.grid).gridToGeographic(
        Math.floor(product.grid.width / 2),
        Math.floor(product.grid.height / 2)
      );
      const [west, south, east, north] = product.bounds;
      label = `${product.modelId}-midpoint`;
      probeLat = midGeo?.lat ?? (south + north) / 2;
      probeLon = midGeo?.lon ?? normalizeLon((west + east + (west > east ? 360 : 0)) / 2);
    }
    const { latE5, lonE5 } = canonicalCoordE5(probeLat, probeLon);
    const entry = addCoord(latE5, lonE5);
    probes.push({ modelId: product.modelId, label: `${product.modelId}:${label}`, coordId: entry.coordId });
  }

  // 2. Optional rights-cleared stations from latest revision pointer (falling back to legacy `stations-active.json`).
  const stationCoordIds = new Set<string>();
  const latestStationRoster = await loadLatestStationRoster(archiveStore, environment, signal);
  if (latestStationRoster) {
    const compiledStations = compileRightsClearedRoster(latestStationRoster.stations);
    for (const c of compiledStations.coords) {
      addCoord(c.latE5, c.lonE5);
      stationCoordIds.add(c.coordId);
    }
  }

  // 3. Optional named soaring launch pins (`pge` and `osm` kept in isolated attribution lists).
  const pgeCoordIds = new Set<string>();
  const osmCoordIds = new Set<string>();
  if (includeLaunches && sitesRootDir) {
    const rawSites = await loadOptionalSitesIndexFromDir(sitesRootDir);
    if (rawSites) {
      const launches = loadLaunchCoordinates(rawSites);
      for (const c of launches.uniqueCoordinates) {
        addCoord(c.latE5, c.lonE5);
      }
      for (const p of launches.bySource.pge) pgeCoordIds.add(p.coordId);
      for (const p of launches.bySource.osm) osmCoordIds.add(p.coordId);
    }
  }

  const coordinates = [...coordMap.values()].sort((a, b) =>
    a.spatialCellId < b.spatialCellId ? -1 : a.spatialCellId > b.spatialCellId ? 1
    : a.coordId < b.coordId ? -1 : a.coordId > b.coordId ? 1 : 0
  );
  const rosterHash = sha256Hex(Buffer.from(JSON.stringify(coordinates)));

  const coordSnapshot: ArchivedRosterCoordinatesSnapshot = {
    version: 1,
    rosterHash,
    coordinateCount: coordinates.length,
    coordinates
  };
  const coordsKey = rosterCoordsKey(environment, rosterHash);
  await putZstdJsonVerifiedByContentHash(
    archiveStore,
    coordsKey,
    coordSnapshot,
    async () => {
      await readArchivedRosterCoordinates(archiveStore, environment, rosterHash, signal);
    },
    signal
  );

  // Persist source attribution under its own content-addressed hash so attribution changes never collide on coordsKey.
  const attrCore = {
    rosterHash,
    sourceCounts: {
      probes: probes.length,
      stations: stationCoordIds.size,
      pge: pgeCoordIds.size,
      osm: osmCoordIds.size
    },
    sources: {
      probes,
      stationCoordIds: [...stationCoordIds].sort(),
      pgeCoordIds: [...pgeCoordIds].sort(),
      osmCoordIds: [...osmCoordIds].sort()
    }
  };
  const attributionHash = sha256Hex(Buffer.from(JSON.stringify(attrCore)));
  const attrSnapshot: ArchivedRosterAttributionSnapshot = {
    version: 1,
    attributionHash,
    ...attrCore
  };
  const attrKey = rosterAttributionKey(environment, attributionHash);
  await putZstdJsonVerifiedByContentHash(
    archiveStore,
    attrKey,
    attrSnapshot,
    async () => {
      const obj = await archiveStore.get(attrKey, undefined, MAX_ROSTER_SNAPSHOT_BYTES, signal);
      if (!obj) throw new Error(`Archived roster attribution snapshot missing after conflict: ${attrKey}`);
      const raw = zstdDecompressSync(obj.bytes, { maxOutputLength: MAX_ROSTER_SNAPSHOT_BYTES });
      const parsedJson = parseBoundedJson(raw, MAX_ROSTER_JSON_TOKENS, MAX_ROSTER_CONTAINER_ENTRIES);
      verifyDecodedRosterAttribution(parsedJson, attributionHash, attrKey);
    },
    signal
  );

  return coordSnapshot;
}

function isRegionalWrfModel(modelId: ModelId): boolean {
  const product = getProduct(modelId);
  return product?.upstream['protocol'] === 'wrf-zarr-v3';
}

function totalSampleShardBytes(manifest: ManifestV5): number {
  let total = 0;
  for (const s of manifest.surfaces) {
    for (const sh of s.samples.shards) total += sh.bytes;
  }
  return total;
}

function totalProfileAndNativeShardBytes(manifest: ManifestV5): number {
  const native = manifest.surfaces.find(s => s.kind === 'native');
  if (!native?.profiles) return 0;
  let total = 0;
  for (const sh of native.samples.shards) total += sh.bytes;
  for (const g of native.profiles.groups) {
    for (const sh of g.shards) total += sh.bytes;
  }
  return total;
}

function parseBuildIdTimestampDayMs(buildId: string): number | null {
  const m = /^(\d{4})(-?)(\d{2})\2(\d{2})T/.exec(buildId);
  if (!m) return null;
  const isoDay = `${m[1]}-${m[3]}-${m[4]}`;
  if (!isValidUtcDateString(isoDay)) return null;
  return Date.parse(`${isoDay}T00:00:00.000Z`);
}

function isBuildIdRecent(buildId: string, nowMs: number, windowMs: number): boolean {
  const dayMs = parseBuildIdTimestampDayMs(buildId);
  if (dayMs === null) return true; // Synthetic test buildId without timestamp prefix.
  return dayMs >= nowMs - windowMs;
}

const COMPACT_DAY_OFFSETS = [-2, -1, 0, 1, 2, 3] as const;

function buildWindow(utcDate: string) {
  const start = Date.parse(`${utcDate}T00:00:00Z`);
  return COMPACT_DAY_OFFSETS.map(offset => start + offset * 86_400_000);
}

/** List each creation day once across the pending cycle dates. Older undated IDs come from the activation ledger. */
async function listCompactionRuns(
  store: ArchiveReadStore, prefix: string, dates: readonly string[], ledger: DrainLedgerResult | undefined, signal?: AbortSignal
) {
  const prefixes = new Set<string>();
  for (const day of new Set(dates.flatMap(buildWindow))) {
    const date = new Date(day).toISOString().slice(0, 10);
    prefixes.add(`${date.replaceAll('-', '')}T`);
    prefixes.add(`${date}T`);
  }
  for (const { buildId } of ledger?.builds ?? []) {
    if (parseBuildIdTimestampDayMs(buildId) === null) prefixes.add(`${buildId}/`);
  }
  const manifests = await pMap(prefixes, async suffix => {
    const objects = await store.list(prefix + suffix, signal);
    return objects.filter(item => item.key.endsWith('/manifest.json'));
  }, { concurrency: COMPACT_DISCOVERY_CONCURRENCY, signal });
  return manifests.flat();
}

interface CompactModelUtcDateParams {
  readonly archiveStore: ArchiveWriteStore;
  readonly environment: Environment;
  readonly model: ModelId;
  readonly targetCompactDate: string;
  readonly prefix: string;
  readonly listedRuns: readonly { readonly key: string }[];
  readonly activeRosterHash: string | undefined;
  readonly rosterCoordinatesCache: Map<string, ArchivedRosterCoordinatesSnapshot>;
  readonly forceRecompact: boolean;
  readonly now: () => number;
  readonly signal?: AbortSignal;
}

async function compactModelUtcDate(params: CompactModelUtcDateParams): Promise<{
  readonly status: 'compacted' | 'empty';
  readonly compaction: { readonly model: ModelId; readonly partitionKey: string; readonly seq: number; readonly totalRows: number } | null;
}> {
  const {
    archiveStore,
    environment,
    model,
    targetCompactDate,
    prefix,
    listedRuns,
    activeRosterHash,
    rosterCoordinatesCache,
    forceRecompact,
    now,
    signal
  } = params;

  const existingCompaction = await readLatestCompactionManifest(archiveStore, environment, model, targetCompactDate, signal);
  const lockedByBuildId = new Map<string, string>();
  for (const src of existingCompaction?.manifest.sources ?? []) {
    lockedByBuildId.set(src.buildId, src.manifestKey);
  }

  const days = new Set(buildWindow(targetCompactDate));
  const candidateManifestKeys = [...lockedByBuildId].map(([buildId, manifestKey]) => ({ buildId, manifestKey }));
  for (const { key } of listedRuns) {
    const rel = key.slice(prefix.length).split('/');
    if (rel.length !== 3) continue;
    const buildId = rel[0]!;
    if (lockedByBuildId.has(buildId)) continue;
    const day = parseBuildIdTimestampDayMs(buildId);
    if (day === null || days.has(day)) candidateManifestKeys.push({ buildId, manifestKey: key });
  }
  if (!candidateManifestKeys.length) return { status: 'empty', compaction: null };

  const inspected = await pMap(candidateManifestKeys, async ({ buildId, manifestKey }) => {
    const manObj = await archiveStore.get(manifestKey, undefined, MAX_MANIFEST_BYTES, signal);
    if (!manObj && lockedByBuildId.has(buildId)) throw new Error(`Prior compacted source manifest missing: ${manifestKey}`);
    if (!manObj) return null;
    const genMan = parseArchiveGenerationManifest(manObj.bytes);
    if (lockedByBuildId.get(buildId) === manifestKey) {
      return { buildId, manifestKey, rosterHash: genMan.rosterHash, matchesDate: true };
    }
    const descKey = genMan.files.descriptors.key;
    const expectedDescKey = manifestKey.replace(/\/manifest\.json$/, '/descriptors.json');
    if (descKey !== expectedDescKey) {
      throw new Error(`Descriptors key outside generation prefix: ${descKey}`);
    }
    const descObj = await archiveStore.get(descKey, undefined, MAX_MANIFEST_BYTES, signal);
    if (
      !descObj
      || descObj.bytes.byteLength !== genMan.files.descriptors.bytes
      || sha256Hex(descObj.bytes) !== genMan.files.descriptors.sha256
    ) {
      throw new Error(`Descriptors missing or hash mismatch: ${descKey}`);
    }
    const desc = parseBoundedJson(descObj.bytes, MAX_MANIFEST_JSON_TOKENS) as { cycle?: unknown };
    const matchesDate = typeof desc.cycle === 'string' && desc.cycle.slice(0, 10) === targetCompactDate;
    return { buildId, manifestKey, rosterHash: genMan.rosterHash, matchesDate };
  }, { concurrency: COMPACT_DISCOVERY_CONCURRENCY, signal });

  const byBuild = new Map<string, { manifestKey: string; rosterHash: string }>();
  for (const entry of inspected) {
    if (!entry || !entry.matchesDate) continue;
    const prev = byBuild.get(entry.buildId);
    const curIsActive = activeRosterHash !== undefined && entry.rosterHash === activeRosterHash;
    const prevIsActive = activeRosterHash !== undefined && prev !== undefined && prev.rosterHash === activeRosterHash;
    if (
      !prev
      || (curIsActive && !prevIsActive)
      || (curIsActive === prevIsActive && entry.manifestKey > prev.manifestKey)
    ) {
      byBuild.set(entry.buildId, { manifestKey: entry.manifestKey, rosterHash: entry.rosterHash });
    }
  }

  if (byBuild.size === 0) {
    return { status: 'empty', compaction: null };
  }

  const allAlreadyCompacted = existingCompaction !== null
    && byBuild.size === lockedByBuildId.size
    && [...byBuild.entries()].every(([bId, val]) => lockedByBuildId.get(bId) === val.manifestKey);
  if (allAlreadyCompacted && !forceRecompact) {
    return { status: 'compacted', compaction: null };
  }

  const spatialCellByCoordId = new Map<string, string>();
  const neededRosters = new Set([...byBuild.values()].map(v => v.rosterHash));
  for (const rHash of neededRosters) {
    let snap = rosterCoordinatesCache.get(rHash);
    if (!snap) {
      snap = await readArchivedRosterCoordinates(archiveStore, environment, rHash, signal);
      rosterCoordinatesCache.set(rHash, snap);
    }
    for (const c of snap.coordinates) {
      spatialCellByCoordId.set(c.coordId, c.spatialCellId);
    }
  }
  const sourceManifestKeys = [...byBuild.values()].map(v => v.manifestKey).sort();
  const compacted = await compactPointGenerations({
    archiveStore,
    environment,
    model,
    partitionKey: targetCompactDate,
    sourceManifestKeys,
    spatialCellByCoordId,
    now: () => new Date(now()),
    signal
  });
  return {
    status: 'compacted',
    compaction: {
      model,
      partitionKey: targetCompactDate,
      seq: compacted.catalog.seq,
      totalRows: compacted.manifest.totalRows
    }
  };
}

interface RunArchiveCycleOptions {
  readonly liveStore: ArchiveReadStore;
  readonly archiveStore: ArchiveWriteStore;
  readonly environment: Environment;
  readonly models?: readonly ModelId[];
  readonly includeLaunches?: boolean;
  readonly sitesRootDir?: string;
  readonly extractPoints?: boolean;
  readonly extractProfiles?: boolean;
  readonly archiveRegionalGrids?: boolean;
  readonly compactDate?: string;
  readonly autoCompactYesterday?: boolean;
  readonly maxCompactDaysPerCycle?: number;
  readonly wholeShardThresholdBytes?: number;
  readonly maxDurationMs?: number;
  readonly now?: () => number;
  readonly signal?: AbortSignal;
}

interface ModelCycleSummary {
  readonly segmentsWritten: number;
  readonly confirmationsCopied: number;
  readonly gridsArchived: number;
  readonly pointsExtracted: number;
  readonly profilesExtracted: number;
  readonly compactions: number;
  readonly archivedBuilds: number;
  readonly recoverableBuilds: number;
  readonly expiringSoonBuilds: number;
  readonly deferredBuilds: number;
  readonly permanentlyLostBuilds: number;
  readonly newlyPermanentlyLostBuilds: number;
  readonly ledgerError?: string;
}

export interface RunArchiveCycleSummary {
  readonly environment: Environment;
  readonly rosterHash: string | null;
  readonly rosterCoordinateCount: number;
  readonly ledgers: Readonly<Record<string, unknown>>;
  readonly gridsArchived: readonly { readonly model: ModelId; readonly buildId: string }[];
  readonly pointsExtracted: readonly { readonly model: ModelId; readonly buildId: string; readonly rowCount: number; readonly readMode: string }[];
  readonly profilesExtracted: readonly { readonly model: ModelId; readonly buildId: string; readonly donorCount: number; readonly readMode: string }[];
  readonly compactions: readonly { readonly model: ModelId; readonly partitionKey: string; readonly seq: number; readonly totalRows: number }[];
  readonly recoverableBuilds: number;
  readonly deferredBuilds: number;
  readonly expiringSoonBuilds: number;
  readonly permanentlyLostBuilds: number;
  readonly newlyPermanentlyLostBuilds: number;
  readonly models: Readonly<Record<string, ModelCycleSummary>>;
  readonly failures: readonly string[];
}

/**
 * Execute one end-to-end production archive cycle:
 * 1. Drain all selected models' publication ledgers & live confirmations first (fast, zero-loss).
 * 2. Persist self-describing coordinate and attribution snapshots (`rosters/v1/{env}/{coords,attribution}/...`).
 * 3. Sort candidate builds by urgency (rolled-off recoverable first, then `expiresAt` ascending) and within `maxDurationMs`:
 *    - Archive standalone regional WRF full-grid bundles (`wrf-zarr-v3` models).
 *    - Extract covered point forecasts (`whole-shard` <= threshold, coalesced `range` > threshold).
 *    - Optionally extract deduplicated native atmospheric profiles.
 * 4. Compact a requested UTC cycle date, or retry pending dates through yesterday within `maxCompactDaysPerCycle`.
 */
async function hasPointGenerationManifest(
  archiveStore: ArchiveReadStore,
  environment: 'staging' | 'production',
  model: ModelId,
  buildId: string,
  signal?: AbortSignal
): Promise<boolean> {
  const prefix = `runs/${environment}/${model}/${buildId}/`;
  for (const { key } of await archiveStore.list(prefix, signal, { delimiter: '/' })) {
    if (key.endsWith('/') && await archiveStore.head(`${key}manifest.json`, signal)) return true;
  }
  return false;
}

export async function runArchiveCycle(options: RunArchiveCycleOptions): Promise<RunArchiveCycleSummary> {
  const {
    liveStore,
    archiveStore,
    environment,
    includeLaunches = true,
    sitesRootDir,
    extractPoints = true,
    extractProfiles = false,
    archiveRegionalGrids = true,
    compactDate,
    autoCompactYesterday = false,
    maxCompactDaysPerCycle = DEFAULT_MAX_COMPACT_DAYS_PER_CYCLE,
    wholeShardThresholdBytes = DEFAULT_WHOLE_SHARD_THRESHOLD_BYTES,
    maxDurationMs = DEFAULT_MAX_DURATION_MS,
    now = () => Date.now(),
    signal
  } = options;
  environmentSchema.parse(environment);
  signal?.throwIfAborted();

  if (!Number.isFinite(maxDurationMs) || maxDurationMs < 0) {
    throw new RangeError(`Invalid maxDurationMs (expected finite non-negative number): ${maxDurationMs}`);
  }
  if (!Number.isSafeInteger(wholeShardThresholdBytes) || wholeShardThresholdBytes < 0) {
    throw new RangeError(`Invalid wholeShardThresholdBytes (expected non-negative safe integer): ${wholeShardThresholdBytes}`);
  }
  if (!Number.isSafeInteger(maxCompactDaysPerCycle) || maxCompactDaysPerCycle < 1) {
    throw new RangeError(`Invalid maxCompactDaysPerCycle (expected positive safe integer): ${maxCompactDaysPerCycle}`);
  }
  const startedAt = now();
  const models = [...new Set((options.models ?? (MODEL_IDS as readonly ModelId[])).map(m => modelIdSchema.parse(m)))];
  if (models.length === 0) {
    throw new Error('runArchiveCycle requires at least one model ID');
  }
  if (compactDate !== undefined && !isValidUtcDateString(compactDate)) {
    throw new Error(`Invalid compactDate (expected valid UTC YYYY-MM-DD): ${compactDate}`);
  }

  const failures: string[] = [];
  const ledgers: Record<string, unknown> = {};
  const drainedByModel = new Map<ModelId, DrainLedgerResult>();
  const ledgerErrors = new Map<ModelId, string>();
  const candidateMap = new Map<string, { model: ModelId; buildId: string; status: 'recoverable' | 'archived'; expiresAt?: string }>();

  // Phase 1: Drain publication ledgers across all models first so fast pointer history is never starved.
  for (const model of models) {
    try {
      const drained = await drainLedger({ liveStore, archiveStore, environment, model, now: now(), signal });
      ledgers[model] = drained;
      drainedByModel.set(model, drained);
      for (const b of drained.builds) {
        if (b.status === 'permanently_lost') {
          if (b.newlyPermanentlyLost) {
            failures.push(`permanently_lost(${model}/${b.buildId})`);
          }
          continue;
        }
        if (
          b.status === 'recoverable'
          || (b.status === 'archived' && (b.expiresAt !== undefined || isBuildIdRecent(b.buildId, startedAt, RECENT_LIVE_BUILD_WINDOW_MS)))
        ) {
          candidateMap.set(`${model}/${b.buildId}`, {
            model,
            buildId: b.buildId,
            status: b.status,
            expiresAt: b.expiresAt
          });
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      ledgers[model] = { error: msg };
      ledgerErrors.set(model, msg);
      failures.push(`ledger(${model}): ${msg}`);
    }
  }

  // Record each model's first pending date before extraction can exhaust the cycle budget.
  const plans: { model: ModelId; checkpoint: Awaited<ReturnType<typeof readCompactionCheckpoint>>; targetDates: string[] }[] = [];
  const reachedCompactionHour = new Date(startedAt).getUTCHours() >= 6;
  const latestEligibleDate = new Date(startedAt - (reachedCompactionHour ? 1 : 2) * 86_400_000).toISOString().slice(0, 10);
  const automatic = autoCompactYesterday && reachedCompactionHour;
  if (compactDate !== undefined) {
    for (const model of models) plans.push({ model, checkpoint: null, targetDates: [compactDate] });
  } else if (automatic) {
    for (const model of models) {
      signal?.throwIfAborted();
      try {
        const checkpoint = await readCompactionCheckpoint(archiveStore, environment, model, signal);
        const first = checkpoint?.lastCompactedDate ?? await initialCompactionDate(archiveStore, environment, model, latestEligibleDate, signal);
        const completed = checkpoint && !checkpoint.retry ? checkpoint.lastCompactedDate : null;
        const targetDates = planCompactionDates(completed, latestEligibleDate, maxCompactDaysPerCycle, first);
        if (targetDates.length) plans.push({ model, checkpoint, targetDates });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        failures.push(`compact(${model}/checkpoint): ${msg}`);
      }
    }
  }

  // Phase 2: Compile and persist self-describing active roster snapshot when point/profile extraction is enabled.
  let rosterSnapshot: ArchivedRosterCoordinatesSnapshot | null = null;
  if (extractPoints || extractProfiles) {
    try {
      rosterSnapshot = await compileAndPersistActiveRoster({
        archiveStore,
        environment,
        includeLaunches,
        sitesRootDir,
        signal
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      failures.push(`roster: ${msg}`);
    }
  }

  // Phase 3: Sort candidate builds by urgency (rolled-off recoverable first, then earliest expiresAt, regional WRF tie-break).
  const candidateUrgency = (cand: { status: 'recoverable' | 'archived'; expiresAt?: string }): number => {
    if (cand.expiresAt !== undefined) {
      const ms = Date.parse(cand.expiresAt);
      if (Number.isFinite(ms)) return ms;
    }
    return cand.status === 'recoverable' ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  };
  const candidateRefs = [...candidateMap.values()].sort((a, b) => {
    const aExp = candidateUrgency(a);
    const bExp = candidateUrgency(b);
    if (aExp !== bExp) return aExp - bExp;
    const aWrf = isRegionalWrfModel(a.model) ? 0 : 1;
    const bWrf = isRegionalWrfModel(b.model) ? 0 : 1;
    if (aWrf !== bWrf) return aWrf - bWrf;
    return a.model.localeCompare(b.model) || a.buildId.localeCompare(b.buildId);
  });

  const gridsArchived: { model: ModelId; buildId: string }[] = [];
  const pointsExtracted: { model: ModelId; buildId: string; rowCount: number; readMode: string }[] = [];
  const profilesExtracted: { model: ModelId; buildId: string; donorCount: number; readMode: string }[] = [];
  const pointExtractionFailedModels = new Set<ModelId>();
  const lateCycles = new Map<ModelId, Set<string>>();
  let deferredBuilds = 0;
  const deferredByModel = new Map<ModelId, number>();
  const markDeferred = (model: ModelId): void => {
    deferredBuilds++;
    deferredByModel.set(model, (deferredByModel.get(model) ?? 0) + 1);
  };

  const pendingGrids = new Set<string>();
  for (const cand of candidateRefs) {
    signal?.throwIfAborted();
    const { model, buildId, expiresAt } = cand;
    const deferred = now() - startedAt >= maxDurationMs;
    const key = `${model}/${buildId}`;
    const liveManifestKey = `builds/${key}/manifest.json`;
    let needGrid = archiveRegionalGrids && isRegionalWrfModel(model);
    // A checkpoint confirms points only. Deferred point archives still need a grid check.
    if (needGrid && (!deferred || cand.status === 'archived')) {
      const retained = expiresAt !== undefined && Date.parse(expiresAt) > startedAt;
      pendingGrids.add(key);
      try {
        needGrid = !await archiveStore.head(gridArchiveKey(environment, model, buildId), signal);
        if (!needGrid) pendingGrids.delete(key);
        else if (deferred && !retained && !await liveStore.head(liveManifestKey, signal)) pendingGrids.delete(key);
      } catch (error) {
        failures.push(`grid(${key}): ${error instanceof Error ? error.message : String(error)}`);
        needGrid = false;
      }
    }
    if (deferred) {
      markDeferred(model);
      continue;
    }

    const needPoints = extractPoints && rosterSnapshot !== null;
    const needProfiles = extractProfiles && rosterSnapshot !== null;
    if (!needGrid && !needPoints && !needProfiles) continue;

    let manifest: ManifestV5;
    let sourceManifestSha256: string;
    try {
      const liveManObj = await liveStore.get(liveManifestKey, undefined, MAX_MANIFEST_BYTES, signal);
      if (!liveManObj) {
        pendingGrids.delete(key); // Expired from live serving bucket.
        continue;
      }
      sourceManifestSha256 = sha256Hex(liveManObj.bytes);
      manifest = manifestV5Schema.parse(parseBoundedJson(liveManObj.bytes, MAX_MANIFEST_JSON_TOKENS));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      pointExtractionFailedModels.add(model);
      failures.push(`manifest(${model}/${buildId}): ${msg}`);
      continue;
    }

    // 3a. Regional WRF full-grid capture (`av-wrf#44`), isolated from point/profile errors.
    if (needGrid) {
      try {
        await archiveBuildGrid({ liveStore, archiveStore, environment, model, buildId, now: () => new Date(now()), signal });
        pendingGrids.delete(key);
        gridsArchived.push({ model, buildId });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        failures.push(`grid(${model}/${buildId}): ${msg}`);
      }
    }

    // 3b. Point forecast extraction (`omitUncoveredPoints: true`), isolated from grid/profile errors.
    if (needPoints && rosterSnapshot) {
      if (now() - startedAt >= maxDurationMs) {
        markDeferred(model);
        continue;
      }
      try {
        const sampleBytes = totalSampleShardBytes(manifest);
        const readMode: 'whole-shard' | 'range' = sampleBytes <= wholeShardThresholdBytes ? 'whole-shard' : 'range';
        const inputIntegrity = readMode === 'whole-shard' ? 'object-sha256' : 'etag-and-bounds';
        const genHash = computeGenerationHash({
          sourceManifestSha256,
          rosterHash: rosterSnapshot.rosterHash,
          inputIntegrity,
          omitUncoveredPoints: true
        });
        const pointManKey = `runs/${environment}/${model}/${buildId}/${genHash}/manifest.json`;
        const alreadyExtracted = Boolean(await archiveStore.head(pointManKey, signal))
          || (cand.status === 'archived' && await hasPointGenerationManifest(archiveStore, environment, model, buildId, signal));
        if (!alreadyExtracted) {
          const date = manifest.cycle.slice(0, 10);
          if (compactDate === undefined && date <= latestEligibleDate) {
            const dates = lateCycles.get(model) ?? new Set<string>();
            dates.add(date);
            lateCycles.set(model, dates);
          }
          const genMan = await extractBuildPoints({
            liveStore,
            archiveStore,
            environment,
            model,
            buildId,
            roster: rosterSnapshot.coordinates,
            rosterHash: rosterSnapshot.rosterHash,
            readMode,
            omitUncoveredPoints: true,
            now: now(),
            signal
          });
          pointsExtracted.push({ model, buildId, rowCount: genMan.rowCount, readMode });
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        pointExtractionFailedModels.add(model);
        failures.push(`points(${model}/${buildId}): ${msg}`);
      }
    }

    // 3c. Optional native donor profile extraction, isolated from grid/point errors.
    if (needProfiles && rosterSnapshot && manifest.surfaces.some(s => s.kind === 'native' && s.profiles)) {
      if (now() - startedAt >= maxDurationMs) {
        markDeferred(model);
        continue;
      }
      try {
        const profBytes = totalProfileAndNativeShardBytes(manifest);
        const readMode: 'whole' | 'range' = profBytes <= wholeShardThresholdBytes ? 'whole' : 'range';
        const inputIntegrity = readMode === 'whole' ? 'object-sha256' : 'etag-and-bounds';
        const genHash = computeGenerationHash({
          sourceManifestSha256,
          rosterHash: rosterSnapshot.rosterHash,
          inputIntegrity
        });
        const profManKey = `profiles/v1/${environment}/${model}/${buildId}/gen-${genHash}/manifest.json`;
        if (!(await archiveStore.head(profManKey, signal))) {
          const profMan = await extractBuildProfiles({
            liveStore,
            archiveStore,
            environment,
            model,
            buildId,
            roster: rosterSnapshot.coordinates,
            rosterHash: rosterSnapshot.rosterHash,
            readMode,
            now: () => new Date(now()),
            signal
          });
          profilesExtracted.push({ model, buildId, donorCount: profMan.donorCount, readMode });
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        failures.push(`profiles(${model}/${buildId}): ${msg}`);
      }
    }
  }

  // Phase 4: Optional (or checkpointed catch-up through yesterday >= 06:00 UTC) cycle-date compaction.
  // A new extraction can land on a completed day between automatic runs.
  for (const [model, dates] of lateCycles) {
    try {
      const plan = plans.find(p => p.model === model);
      const checkpoint = automatic ? plan?.checkpoint : await readCompactionCheckpoint(archiveStore, environment, model, signal);
      if (!checkpoint || checkpoint.retry || !dates.has(checkpoint.lastCompactedDate)) continue;
      if (!plan) {
        await deferCompactionRecheck(archiveStore, checkpoint, signal);
      } else if (plan.targetDates[0] !== checkpoint.lastCompactedDate) {
        plan.targetDates = planCompactionDates(null, latestEligibleDate, maxCompactDaysPerCycle, checkpoint.lastCompactedDate);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      failures.push(`compact(${model}/checkpoint): ${msg}`);
    }
  }
  const compactions: { model: ModelId; partitionKey: string; seq: number; totalRows: number }[] = [];
  if (plans.length) {
    const isPointExtractionIncomplete = (model: ModelId): boolean =>
      ledgerErrors.has(model)
      || (extractPoints && rosterSnapshot === null)
      || pointExtractionFailedModels.has(model)
      || (deferredByModel.get(model) ?? 0) > 0;
    const rosterCoordinatesCache = new Map<string, ArchivedRosterCoordinatesSnapshot>();
    if (rosterSnapshot) {
      rosterCoordinatesCache.set(rosterSnapshot.rosterHash, rosterSnapshot);
    }

    const unfinished = new Set(plans);
    for (const plan of plans) {
      signal?.throwIfAborted();
      if (now() - startedAt >= maxDurationMs) break;

      const { model, targetDates } = plan;
      let checkpoint = plan.checkpoint;
      const prefix = `runs/${environment}/${model}/`;
      let listedRuns: Awaited<ReturnType<ArchiveWriteStore['list']>>;
      try {
        listedRuns = await listCompactionRuns(archiveStore, prefix, targetDates, drainedByModel.get(model), signal);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        failures.push(`compact(${model}): ${msg}`);
        continue;
      }

      for (const targetCompactDate of targetDates) {
        signal?.throwIfAborted();
        if (now() - startedAt >= maxDurationMs) break;
        try {
          const result = await compactModelUtcDate({
            archiveStore,
            environment,
            model,
            targetCompactDate,
            prefix,
            listedRuns,
            activeRosterHash: rosterSnapshot?.rosterHash,
            rosterCoordinatesCache,
            forceRecompact: compactDate !== undefined,
            now,
            signal
          });
          if (result.compaction) {
            compactions.push(result.compaction);
          }
          if (compactDate === undefined && !isPointExtractionIncomplete(model)) {
            checkpoint = await advanceCompactionCheckpoint(
              archiveStore,
              environment,
              model,
              targetCompactDate,
              result.status,
              new Date(now()).toISOString(),
              checkpoint,
              signal
            );
            unfinished.delete(plan);
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          failures.push(`compact(${model}/${targetCompactDate}): ${msg}`);
          // Stop advancing dates for this model so the checkpoint stays before the failed date.
          break;
        }
      }
    }
    // A failed recheck has no gap in the dates for the next run to discover.
    for (const { model, checkpoint, targetDates } of unfinished) {
      if (!checkpoint || checkpoint.retry || checkpoint.lastCompactedDate !== targetDates[0]) continue;
      try {
        await deferCompactionRecheck(archiveStore, checkpoint, signal);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        failures.push(`compact(${model}/checkpoint): ${msg}`);
      }
    }
  }

  const extractedPointKeys = new Set(pointsExtracted.map(p => `${p.model}/${p.buildId}`));
  const gridsByModel = new Map<ModelId, number>();
  for (const g of gridsArchived) gridsByModel.set(g.model, (gridsByModel.get(g.model) ?? 0) + 1);
  const pointsByModel = new Map<ModelId, number>();
  for (const p of pointsExtracted) pointsByModel.set(p.model, (pointsByModel.get(p.model) ?? 0) + 1);
  const profilesByModel = new Map<ModelId, number>();
  for (const p of profilesExtracted) profilesByModel.set(p.model, (profilesByModel.get(p.model) ?? 0) + 1);
  const compactionsByModel = new Map<ModelId, number>();
  for (const c of compactions) compactionsByModel.set(c.model, (compactionsByModel.get(c.model) ?? 0) + 1);

  let recoverableBuilds = 0;
  let expiringSoonBuilds = 0;
  let permanentlyLostBuilds = 0;
  let newlyPermanentlyLostBuilds = 0;
  const modelSummaries: Record<string, ModelCycleSummary> = {};

  for (const model of models) {
    const drained = drainedByModel.get(model);
    const ledgerError = ledgerErrors.get(model);
    let archivedCount = 0;
    let recoverableCount = 0;
    let expiringSoonCount = 0;
    let permanentlyLostCount = 0;
    let newlyPermanentlyLostCount = 0;

    if (drained) {
      for (const b of drained.builds) {
        const key = `${model}/${b.buildId}`;
        const pendingGrid = pendingGrids.has(key);
        if (!pendingGrid && (b.status === 'archived' || extractedPointKeys.has(key))) {
          archivedCount++;
        } else if (pendingGrid || b.status === 'recoverable') {
          recoverableCount++;
          if (b.expiringSoon || (pendingGrid && expiresSoon(b.expiresAt, startedAt))) expiringSoonCount++;
        } else {
          permanentlyLostCount++;
          if (b.newlyPermanentlyLost) newlyPermanentlyLostCount++;
        }
      }
    }

    recoverableBuilds += recoverableCount;
    expiringSoonBuilds += expiringSoonCount;
    permanentlyLostBuilds += permanentlyLostCount;
    newlyPermanentlyLostBuilds += newlyPermanentlyLostCount;

    modelSummaries[model] = {
      segmentsWritten: drained?.segmentsWritten ?? 0,
      confirmationsCopied: drained?.confirmationsCopied ?? 0,
      gridsArchived: gridsByModel.get(model) ?? 0,
      pointsExtracted: pointsByModel.get(model) ?? 0,
      profilesExtracted: profilesByModel.get(model) ?? 0,
      compactions: compactionsByModel.get(model) ?? 0,
      archivedBuilds: archivedCount,
      recoverableBuilds: recoverableCount,
      expiringSoonBuilds: expiringSoonCount,
      deferredBuilds: deferredByModel.get(model) ?? 0,
      permanentlyLostBuilds: permanentlyLostCount,
      newlyPermanentlyLostBuilds: newlyPermanentlyLostCount,
      ...(ledgerError !== undefined ? { ledgerError } : {})
    };
  }

  return {
    environment,
    rosterHash: rosterSnapshot?.rosterHash ?? null,
    rosterCoordinateCount: rosterSnapshot?.coordinateCount ?? 0,
    ledgers,
    gridsArchived,
    pointsExtracted,
    profilesExtracted,
    compactions,
    recoverableBuilds,
    deferredBuilds,
    expiringSoonBuilds,
    permanentlyLostBuilds,
    newlyPermanentlyLostBuilds,
    models: modelSummaries,
    failures
  };
}
