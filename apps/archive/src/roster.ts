import { createHash } from 'node:crypto';
import { encodeBoundedJson, MAX_MANIFEST_BYTES, parseBoundedJson } from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import * as z from 'zod';
import { putImmutableVerified, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

export const MAX_ROSTER_SNAPSHOT_BYTES = 32 * 1024 * 1024;
export const MAX_ROSTER_JSON_TOKENS = 2_000_000;
export const MAX_ROSTER_CONTAINER_ENTRIES = 100_000;

const MAX_POINTER_RETRIES = 4;
const environmentSchema = z.enum(['staging', 'production']);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

const stationRosterPointerSchema = z.strictObject({
  version: z.literal(1),
  revision: z.number().int().positive(),
  environment: environmentSchema,
  rosterHash: sha256Schema,
  snapshotKey: z.string().min(1),
  payloadSha256: sha256Schema,
  acceptedCount: z.number().int().positive(),
  updatedAt: z.string().datetime()
});
type StationRosterPointer = z.infer<typeof stationRosterPointerSchema>;

const stationRevisionPrefix = (environment: Environment): string =>
  `rosters/v1/${environment}/stations-revisions/seq-`;

const stationRevisionKey = (environment: Environment, revision: number): string =>
  `${stationRevisionPrefix(environment)}${String(Number.MAX_SAFE_INTEGER - revision).padStart(16, '0')}.json`;

const stationSnapshotKey = (environment: Environment, payloadSha256: string): string =>
  `rosters/v1/${environment}/stations/${payloadSha256}.json`;

/**
 * Rights-cleared public-domain station networks eligible for archive retention and redistribution.
 * @internal
 */
export const PUBLIC_DOMAIN_STATION_NETWORKS = [
  'awc',
  'iem',
  'raws',
  'ndbc',
  'eccc',
  'snotel',
  'wmo_nz'
] as const;
export type PublicDomainStationNetwork = (typeof PUBLIC_DOMAIN_STATION_NETWORKS)[number];
const PUBLIC_DOMAIN_NETWORK_SET: ReadonlySet<string> = new Set(PUBLIC_DOMAIN_STATION_NETWORKS);

export function isPublicDomainStationNetwork(network: string): network is PublicDomainStationNetwork {
  return PUBLIC_DOMAIN_NETWORK_SET.has(network);
}

const licenseCapabilitiesSchema = z.strictObject({
  allowRetention: z.boolean(),
  allowEvaluation: z.boolean(),
  allowMlTraining: z.boolean(),
  allowRedistribution: z.boolean()
});
type LicenseCapabilities = z.infer<typeof licenseCapabilitiesSchema>;

const stationEpochInputSchema = z.strictObject({
  sourceNetwork: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  stationId: z.string().min(1).max(128),
  epochId: z.string().min(1).max(128),
  lat: z.number().finite().min(-90).max(90),
  lon: z.number().finite().min(-180).max(180),
  elevationM: z.number().finite().nullable(),
  sensorHeightM: z.number().finite().positive().nullable(),
  gustWindowSeconds: z.number().int().nonnegative().nullable(),
  effectiveFrom: z.string().datetime(),
  effectiveTo: z.string().datetime().nullable(),
  isPrivate: z.literal(false),
  license: licenseCapabilitiesSchema
});
export type StationEpochInput = z.infer<typeof stationEpochInputSchema>;

export interface StationEpochMapping {
  readonly sourceNetwork: string;
  readonly stationId: string;
  readonly epochId: string;
  readonly coordId: string;
  readonly latE5: number;
  readonly lonE5: number;
  readonly spatialCellId: string;
  readonly elevationM: number | null;
  readonly sensorHeightM: number | null;
  readonly gustWindowSeconds: number | null;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly license: LicenseCapabilities;
}

interface CompiledRosterCoordinate {
  readonly coordId: string;
  readonly latE5: number;
  readonly lonE5: number;
  readonly spatialCellId: string;
}

interface CompiledRoster {
  readonly version: 1;
  readonly rosterHash: string;
  readonly coords: readonly CompiledRosterCoordinate[];
  readonly sources: Readonly<Record<string, readonly StationEpochMapping[]>>;
  readonly rejectedCount: number;
}

/** Normalize WGS84 coordinates to 1e-5 degree integers (canonicalizing +180 to -180 and -0 to 0). */
export function canonicalCoordE5(lat: number, lon: number): { latE5: number; lonE5: number } {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    throw new RangeError(`Invalid WGS84 coordinate: (${lat}, ${lon})`);
  }
  const latE5 = Math.round(lat * 1e5) || 0;
  let lonE5 = Math.round(lon * 1e5) || 0;
  if (Math.abs(latE5) === 9_000_000) lonE5 = 0;
  else if (lonE5 === 18_000_000) lonE5 = -18_000_000;
  return { latE5, lonE5 };
}

/** Deterministic unsigned 64-bit coordinate ID serialized as a lossless decimal BigInt string. */
export function compileCoordinateId(latE5: number, lonE5: number): string {
  const digest = createHash('sha256').update(`${latE5},${lonE5}`).digest();
  return digest.readBigUInt64BE(0).toString(10);
}

/** Deterministic 64-bit Morton (Z-order) spatial cell ID (16-char lowercase hex) from WGS84 1e-5 degrees. */
export function compileSpatialCellId(latE5: number, lonE5: number): string {
  if (!Number.isSafeInteger(latE5) || latE5 < -9_000_000 || latE5 > 9_000_000
      || !Number.isSafeInteger(lonE5) || lonE5 < -18_000_000 || lonE5 > 18_000_000) {
    throw new RangeError(`Spatial cell coordinate out of range: (${latE5}, ${lonE5})`);
  }
  const x = BigInt(lonE5 + 18_000_000); // [0, 36_000_000] fits in 26 bits
  const y = BigInt(latE5 + 9_000_000);  // [0, 18_000_000] fits in 25 bits
  let morton = 0n;
  for (let bit = 0n; bit < 26n; bit++) {
    morton |= ((x >> bit) & 1n) << (2n * bit);
    morton |= ((y >> bit) & 1n) << (2n * bit + 1n);
  }
  return morton.toString(16).padStart(16, '0');
}

/**
 * Compiles a frozen, rights-cleared public coordinate roster. Rejects private pins and sources lacking
 * `allowRetention`, checks 64-bit coordinate hash collisions, sorts pure coordinates spatially, and keeps
 * per-source epoch mappings isolated by `sourceNetwork`.
 */
export function compileRightsClearedRoster(inputs: readonly StationEpochInput[]): CompiledRoster {
  const coordById = new Map<string, CompiledRosterCoordinate>();
  const sourcesMap = new Map<string, StationEpochMapping[]>();
  const seenEpochKeys = new Set<string>();
  let rejectedCount = 0;

  for (const raw of inputs) {
    const item = stationEpochInputSchema.parse(raw);
    if (!item.license.allowRetention) {
      rejectedCount++;
      continue;
    }
    const epochKey = `${item.sourceNetwork}\0${item.stationId}\0${item.epochId}`;
    if (seenEpochKeys.has(epochKey)) {
      throw new RangeError(`Duplicate station epoch: ${item.sourceNetwork}/${item.stationId}/${item.epochId}`);
    }
    seenEpochKeys.add(epochKey);
    if (item.effectiveTo !== null && Date.parse(item.effectiveTo) <= Date.parse(item.effectiveFrom)) {
      throw new RangeError(`Invalid station epoch interval for ${item.stationId}/${item.epochId}`);
    }
    const { latE5, lonE5 } = canonicalCoordE5(item.lat, item.lon);
    const coordId = compileCoordinateId(latE5, lonE5);
    const spatialCellId = compileSpatialCellId(latE5, lonE5);
    const existing = coordById.get(coordId);
    if (existing && (existing.latE5 !== latE5 || existing.lonE5 !== lonE5)) {
      throw new Error(`64-bit coordId collision detected for (${latE5}, ${lonE5})`);
    }
    if (!existing) coordById.set(coordId, { coordId, latE5, lonE5, spatialCellId });

    const mapping: StationEpochMapping = {
      sourceNetwork: item.sourceNetwork,
      stationId: item.stationId,
      epochId: item.epochId,
      coordId,
      latE5,
      lonE5,
      spatialCellId,
      elevationM: item.elevationM,
      sensorHeightM: item.sensorHeightM,
      gustWindowSeconds: item.gustWindowSeconds,
      effectiveFrom: item.effectiveFrom,
      effectiveTo: item.effectiveTo,
      license: item.license
    };
    const list = sourcesMap.get(item.sourceNetwork) ?? [];
    list.push(mapping);
    sourcesMap.set(item.sourceNetwork, list);
  }

  const coords = [...coordById.values()].sort((a, b) =>
    a.spatialCellId.localeCompare(b.spatialCellId) || (BigInt(a.coordId) < BigInt(b.coordId) ? -1 : BigInt(a.coordId) > BigInt(b.coordId) ? 1 : 0)
  );
  const sources: Record<string, StationEpochMapping[]> = {};
  for (const [network, list] of [...sourcesMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const sorted = list.sort((a, b) =>
      a.stationId.localeCompare(b.stationId)
      || Date.parse(a.effectiveFrom) - Date.parse(b.effectiveFrom)
      || a.epochId.localeCompare(b.epochId)
    );
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!, curr = sorted[i]!;
      if (prev.stationId === curr.stationId && (prev.effectiveTo === null || Date.parse(prev.effectiveTo) > Date.parse(curr.effectiveFrom))) {
        throw new RangeError(`Overlapping station epochs for ${network}/${curr.stationId}: ${prev.epochId} and ${curr.epochId}`);
      }
    }
    sources[network] = sorted;
  }
  const rosterHash = sha256Hex(Buffer.from(JSON.stringify(coords)));
  return { version: 1, rosterHash, coords, sources, rejectedCount };
}

interface PublicDomainRosterCompilation {
  readonly compiled: CompiledRoster;
  readonly acceptedInputs: readonly StationEpochInput[];
  readonly rejectedCount: number;
  readonly rejectedByNetwork: number;
  readonly rejectedByLicense: number;
}

/**
 * Filters raw station epoch records strictly to rights-cleared public-domain networks
 * (`awc`, `iem`, `raws`, `ndbc`, `eccc`, `snotel`, `wmo_nz`) with retention, evaluation,
 * and redistribution allowed, then compiles and validates the accepted roster.
 */
export function compilePublicDomainRoster(inputs: readonly StationEpochInput[]): PublicDomainRosterCompilation {
  const accepted: StationEpochInput[] = [];
  let rejectedByNetwork = 0;
  let rejectedByLicense = 0;

  for (const raw of inputs) {
    const item = stationEpochInputSchema.parse(raw);
    if (!isPublicDomainStationNetwork(item.sourceNetwork)) {
      rejectedByNetwork++;
      continue;
    }
    if (!item.license.allowRetention || !item.license.allowEvaluation || !item.license.allowRedistribution) {
      rejectedByLicense++;
      continue;
    }
    accepted.push(item);
  }

  accepted.sort((a, b) =>
    a.sourceNetwork.localeCompare(b.sourceNetwork)
    || a.stationId.localeCompare(b.stationId)
    || Date.parse(a.effectiveFrom) - Date.parse(b.effectiveFrom)
    || a.epochId.localeCompare(b.epochId)
  );
  const compiled = compileRightsClearedRoster(accepted);
  return {
    compiled,
    acceptedInputs: accepted,
    rejectedCount: rejectedByNetwork + rejectedByLicense + compiled.rejectedCount,
    rejectedByNetwork,
    rejectedByLicense
  };
}

interface UploadPublicDomainRosterResult {
  readonly key: string;
  readonly pointerKey: string;
  readonly revision: number;
  readonly environment: Environment;
  readonly written: boolean;
  readonly sha256: string;
  readonly bytes: number;
  readonly rosterHash: string;
  readonly acceptedCount: number;
  readonly uniqueCoords: number;
  readonly networks: readonly string[];
  readonly rejectedCount: number;
  readonly rejectedByNetwork: number;
  readonly rejectedByLicense: number;
}

async function readLatestStationRosterPointer(
  store: ArchiveReadStore,
  environment: Environment,
  signal?: AbortSignal
): Promise<StationRosterPointer | null> {
  environmentSchema.parse(environment);
  const [latest] = await store.list(stationRevisionPrefix(environment), signal, { limit: 1 });
  if (!latest) return null;
  const { key } = latest;
  const obj = await store.get(key, undefined, MAX_MANIFEST_BYTES, signal);
  if (!obj) {
    throw new Error(`Missing station roster pointer: ${key}`);
  }
  const head = await store.head(key, signal);
  if (head?.metadata?.sha256 && head.metadata.sha256 !== sha256Hex(obj.bytes)) {
    throw new Error(`Unverified station roster pointer: ${key}`);
  }
  const state = stationRosterPointerSchema.parse(parseBoundedJson(obj.bytes));
  if (
    state.environment !== environment
    || stationRevisionKey(environment, state.revision) !== key
    || state.snapshotKey !== stationSnapshotKey(environment, state.payloadSha256)
  ) {
    throw new Error(`Invalid station roster pointer: ${key}`);
  }
  return state;
}

/**
 * Loads the latest station roster snapshot from append-only revision pointers
 * (`rosters/v1/{env}/stations-revisions/seq-*`), falling back to legacy
 * `rosters/v1/{env}/stations-active.json` if no revision pointer exists.
 */
export async function loadLatestStationRoster(
  store: ArchiveReadStore,
  environment: Environment,
  signal?: AbortSignal
): Promise<{ readonly key: string; readonly revision: number | null; readonly stations: readonly StationEpochInput[] } | null> {
  environmentSchema.parse(environment);
  const pointer = await readLatestStationRosterPointer(store, environment, signal);
  if (pointer) {
    const obj = await store.get(pointer.snapshotKey, undefined, MAX_ROSTER_SNAPSHOT_BYTES, signal);
    if (!obj) {
      throw new Error(`Missing station roster snapshot referenced by pointer: ${pointer.snapshotKey}`);
    }
    if (sha256Hex(obj.bytes) !== pointer.payloadSha256) {
      throw new Error(`Station roster snapshot digest mismatch: ${pointer.snapshotKey}`);
    }
    const parsed = parseBoundedJson(obj.bytes, MAX_ROSTER_JSON_TOKENS, MAX_ROSTER_CONTAINER_ENTRIES);
    if (!Array.isArray(parsed)) {
      throw new Error(`${pointer.snapshotKey} must contain a JSON array of StationEpochInput records`);
    }
    return { key: pointer.snapshotKey, revision: pointer.revision, stations: parsed as StationEpochInput[] };
  }

  const legacyKey = `rosters/v1/${environment}/stations-active.json`;
  const legacyObj = await store.get(legacyKey, undefined, MAX_ROSTER_SNAPSHOT_BYTES, signal);
  if (!legacyObj) return null;
  const parsed = parseBoundedJson(legacyObj.bytes, MAX_ROSTER_JSON_TOKENS, MAX_ROSTER_CONTAINER_ENTRIES);
  if (!Array.isArray(parsed)) {
    throw new Error(`${legacyKey} must contain a JSON array of StationEpochInput records`);
  }
  return { key: legacyKey, revision: null, stations: parsed as StationEpochInput[] };
}

/**
 * Compiles a public-domain station roster and writes an immutable content-addressed snapshot
 * (`rosters/v1/{env}/stations/{payloadSha256}.json`) plus a monotonic append-only revision pointer
 * (`rosters/v1/{env}/stations-revisions/seq-...json`).
 */
export async function uploadPublicDomainStationRoster(options: {
  readonly archiveStore: ArchiveWriteStore;
  readonly environment: Environment;
  readonly inputs: readonly StationEpochInput[];
  readonly updatedAt?: string;
  readonly signal?: AbortSignal;
}): Promise<UploadPublicDomainRosterResult> {
  const { archiveStore, environment, inputs, updatedAt = new Date().toISOString(), signal } = options;
  environmentSchema.parse(environment);
  const result = compilePublicDomainRoster(inputs);
  if (result.acceptedInputs.length === 0) {
    throw new Error('Public-domain station roster is empty after filtering');
  }

  const bytes = Buffer.from(`${JSON.stringify(result.acceptedInputs)}\n`, 'utf8');
  const payloadSha256 = sha256Hex(bytes);
  const snapshotKey = stationSnapshotKey(environment, payloadSha256);
  const snapshotPut = await putImmutableVerified(
    archiveStore,
    snapshotKey,
    bytes,
    'application/json',
    signal,
    { rosterHash: result.compiled.rosterHash }
  );

  let base = await readLatestStationRosterPointer(archiveStore, environment, signal);
  for (let attempt = 0; attempt < MAX_POINTER_RETRIES; attempt++) {
    if (base && base.rosterHash === result.compiled.rosterHash && base.payloadSha256 === snapshotPut.sha256) {
      return {
        key: snapshotKey,
        pointerKey: stationRevisionKey(environment, base.revision),
        revision: base.revision,
        environment,
        written: false,
        sha256: snapshotPut.sha256,
        bytes: snapshotPut.bytes,
        rosterHash: result.compiled.rosterHash,
        acceptedCount: result.acceptedInputs.length,
        uniqueCoords: result.compiled.coords.length,
        networks: Object.keys(result.compiled.sources),
        rejectedCount: result.rejectedCount,
        rejectedByNetwork: result.rejectedByNetwork,
        rejectedByLicense: result.rejectedByLicense
      };
    }

    const nextRevision = (base?.revision ?? 0) + 1;
    const pointerKey = stationRevisionKey(environment, nextRevision);
    const pointer: StationRosterPointer = {
      version: 1,
      revision: nextRevision,
      environment,
      rosterHash: result.compiled.rosterHash,
      snapshotKey,
      payloadSha256: snapshotPut.sha256,
      acceptedCount: result.acceptedInputs.length,
      updatedAt
    };
    const pointerBytes = encodeBoundedJson(pointer, MAX_MANIFEST_BYTES);
    try {
      await putImmutableVerified(archiveStore, pointerKey, pointerBytes, 'application/json', signal);
      return {
        key: snapshotKey,
        pointerKey,
        revision: nextRevision,
        environment,
        written: true,
        sha256: snapshotPut.sha256,
        bytes: snapshotPut.bytes,
        rosterHash: result.compiled.rosterHash,
        acceptedCount: result.acceptedInputs.length,
        uniqueCoords: result.compiled.coords.length,
        networks: Object.keys(result.compiled.sources),
        rejectedCount: result.rejectedCount,
        rejectedByNetwork: result.rejectedByNetwork,
        rejectedByLicense: result.rejectedByLicense
      };
    } catch (error) {
      signal?.throwIfAborted();
      if (await archiveStore.head(pointerKey, signal)) {
        base = await readLatestStationRosterPointer(archiveStore, environment, signal);
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Failed to advance station roster revision for ${environment} after ${MAX_POINTER_RETRIES} conflicts`);
}
