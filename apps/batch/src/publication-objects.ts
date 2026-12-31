import { resolve } from 'node:path';
import { type ManifestV5, type parseProvenance } from '@av/contracts';
import { WIND_FRAME_LIMIT, WIND_ROOT_LIMIT, parseFrameLayout } from '@av/contracts/wind-data';
import { parseWindRoot, windFrameObjects, windLayoutObjects } from './wind-data.js';
import { readLocalFile, sha256 } from './local-file.js';
import { runConcurrent } from './concurrent.js';
import type { ObjectStorage } from './storage.js';

const DESCRIPTOR_READ_CONCURRENCY = 8;

interface ForecastObject {
  key: string;
  sha256: string;
  contentType: string;
  bytes?: number;
}


/** List numeric packs before raster archives in publication order. */
export function forecastObjects(manifest: ManifestV5): ForecastObject[] {
  const packs = manifest.surfaces.flatMap(surface => [...surface.samples.shards, ...(surface.profiles?.groups.flatMap(group => group.shards) ?? [])]);
  return [
    ...packs.map(({ key, sha256, bytes }) => ({ key, sha256, bytes, contentType: 'application/octet-stream' })),
    ...manifest.artifacts.map(({ tilesKey: key, tilesSha256: sha256 }) => ({ key, sha256, contentType: 'application/vnd.pmtiles' }))
  ];
}

async function readDescriptorBytes(root: string, key: string, limit: number, expectedBytes: number, remote?: { store: Pick<ObjectStorage, 'get'>; signal?: AbortSignal }): Promise<Uint8Array> {
  remote?.signal?.throwIfAborted();
  const local = await readLocalFile(resolve(root, key), limit, expectedBytes).catch((error: NodeJS.ErrnoException) => {
    if (error?.code === 'ENOENT' && remote) return null;
    throw error;
  });
  if (local) return local;
  const fetched = await remote!.store.get(key, undefined, expectedBytes, remote!.signal);
  if (!fetched) throw new Error(`Missing numeric wind descriptor: ${key}`);
  return fetched.bytes;
}

/** Enumerate verified numeric wind shards, indexes, frame descriptors, and root descriptor in publication order. */
async function windObjects(root: string, manifest: ManifestV5, remote?: { store: Pick<ObjectStorage, 'get'>; signal?: AbortSignal }): Promise<ForecastObject[]> {
  if (!manifest.mapData) return [];
  const prefix = `builds/${manifest.model}/${manifest.buildId}`, rootKey = `${prefix}/map-data.json`;
  const rootBytes = await readDescriptorBytes(root, rootKey, WIND_ROOT_LIMIT, manifest.mapData.bytes, remote);
  if (rootBytes.byteLength !== manifest.mapData.bytes || sha256(rootBytes) !== manifest.mapData.sha256) throw new Error('Wind root digest mismatch');
  const { frames, layout, grids } = parseWindRoot(rootBytes, manifest), objects: ForecastObject[] = [];
  const layoutBytes = layout && layout !== 'heterogeneous'
    ? await readDescriptorBytes(root, `${prefix}/map-data/layout.json`, WIND_FRAME_LIMIT, layout.bytes, remote)
    : undefined;
  objects.push(...windLayoutObjects(prefix, layout, layoutBytes));
  const shared = layoutBytes ? parseFrameLayout(layoutBytes) : undefined;
  const frameParts = await runConcurrent(frames, DESCRIPTOR_READ_CONCURRENCY, async frame => {
    remote?.signal?.throwIfAborted();
    return windFrameObjects(prefix, frame, await readDescriptorBytes(root, `${prefix}/map-data/${frame.id}.json`, WIND_FRAME_LIMIT, frame.bytes, remote), grids, shared);
  });
  objects.push(...frameParts.flat());
  objects.push({ key: rootKey, sha256: manifest.mapData.sha256, bytes: manifest.mapData.bytes, contentType: 'application/json' });
  return objects;
}

/** Enumerate all immutable forecast build objects (packs, raster archives, and opted-in numeric wind objects). */
export async function buildObjects(root: string, manifest: ManifestV5, remote?: { store: Pick<ObjectStorage, 'get'>; signal?: AbortSignal }): Promise<ForecastObject[]> {
  return [...forecastObjects(manifest), ...(await windObjects(root, manifest, remote))];
}

/** List separately stored frame receipts in provenance index order. */
export function provenanceObjects(value: ReturnType<typeof parseProvenance>) {
  return value.frames.map(frame => ({ ...frame, contentType: 'application/json' as const }));
}
