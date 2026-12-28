import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelId } from '@av/contracts';
import { routeWeatherModel } from '@av/contracts/route-weather';
import { xcFileKey } from '@av/contracts/xc-file';
import { AIRSPACE_TILE_ZOOM, airspaceTileKeys, createXcAirspaceIndex, decodeAirspaceMvtTile, type DecodedAirspaceTile, type XcAirspaceIndex } from '../packages/xc/src/index.js';
import { readBuildManifest, type BuildStore } from '../apps/archive/src/build-reader.js';
import { buildXcFile, readXcLattice } from '../apps/archive/src/xc-file.js';
import { writeImmutable } from '../apps/batch/src/immutable-upload.js';
import { readPointer } from '../apps/batch/src/publication.js';
import type { ObjectStorage } from '../apps/batch/src/storage.js';
import { needsRouteWeather, pruneRouteWeather, stageRouteWeather } from './route-weather.js';

interface XcFileOutcome {
  /** `present`: the build has its XC file already. `unavailable`: no pointer or no map data. */
  status: 'written' | 'present' | 'unavailable';
  buildId?: string;
  reason?: string;
  tiles?: number;
  detailTiles?: number;
  frames?: number;
  bytes?: number;
  largestTile?: number;
  reads?: number;
  readBytes?: number;
  deleted?: number;
  routeWeather?: { objects: number; bytes: number };
}

async function loadLocalAirspace(dir: string | undefined): Promise<XcAirspaceIndex | undefined> {
  if (!dir) return undefined;
  const keys = airspaceTileKeys(await readFile(join(dir, 'tiles.json'), 'utf8'));
  const T = 1 << AIRSPACE_TILE_ZOOM;
  const map = new Map<number, DecodedAirspaceTile>();
  for (const key of keys) {
    const x = Math.floor(key / T), y = key % T;
    const bytes = await readFile(join(dir, String(AIRSPACE_TILE_ZOOM), String(x), `${y}.pbf`));
    map.set(key, decodeAirspaceMvtTile(bytes));
  }
  return createXcAirspaceIndex(map);
}

/** Share verified weather reads between the XC reach file and the optional route inputs. Either file can resume alone. */
export async function writeXcFile(
  store: ObjectStorage,
  model: ModelId,
  options: { buildId?: string; airspaceDir?: string; signal?: AbortSignal } = {}
): Promise<XcFileOutcome> {
  const { signal } = options, { pointer } = await readPointer(store, model, signal);
  if (!pointer) return { status: 'unavailable', reason: 'no pointer' };
  const buildId = options.buildId ?? pointer.latestBuildId;
  const row = pointer.retained.find(item => item.buildId === buildId);
  if (!row) throw new Error(`XC file build is not retained: ${buildId}`);
  if (!row.mapData) return { status: 'unavailable', buildId, reason: 'no map data' };

  const key = xcFileKey(model, buildId), hasXc = !!await store.head(key, signal);
  // Keep the shared solve alive on a route-only failure. Report it once reach is durable.
  let routeFailure: { error: unknown } | undefined;
  function deferRouteFailure(error: unknown) {
    signal?.throwIfAborted();
    if (hasXc) throw error;
    routeFailure = { error };
    return undefined;
  }
  const routes = routeWeatherModel(model), capture = routes && await needsRouteWeather(store, model, buildId, signal).catch(deferRouteFailure);
  const written = !hasXc || capture ? await write(row.mapData) : null;
  const { pointer: current } = await readPointer(store, model, signal);
  const retained = current?.retained.map(item => xcFileKey(model, item.buildId));
  const old = retained ? (await store.list(`xc/v1/${model}/`, signal)).map(obj => obj.key).filter(item => item !== key && !retained.includes(item)) : [];
  if (old.length) await store.delete(old, signal);
  const retired = routes && current ? await pruneRouteWeather(store, pointer, current, buildId, signal) : 0;
  return { status: hasXc ? 'present' : 'written', buildId, ...written, deleted: old.length + retired };

  async function write(mapData: NonNullable<typeof row>['mapData'] & {}) {
    const [{ manifest }, airspace] = await Promise.all([
      readBuildManifest(store, model, buildId, signal),
      hasXc ? undefined : loadLocalAirspace(options.airspaceDir ?? (process.env.VITE_AIRSPACE ? join('output/airspace', process.env.VITE_AIRSPACE) : undefined))
    ]);
    let reads = 0, readBytes = 0;
    const source: BuildStore = {
      head: (...args) => store.head(...args),
      async get(...args) {
        const read = await store.get(...args);
        reads++; readBytes += read?.bytes.byteLength ?? 0;
        return read;
      }
    };
    const stage = capture ? await stageRouteWeather(store, manifest, mapData, signal).catch(deferRouteFailure) : undefined;
    try {
      let reach;
      if (!hasXc) {
        const { bytes, ...outcome } = await buildXcFile(source, manifest, mapData, signal, airspace, stage && (async (frame, data) => {
          if (!routeFailure) await stage.onRouteFrame(frame, data).catch(deferRouteFailure);
        }));
        await writeImmutable(store, key, bytes, { contentType: 'application/octet-stream', signal, requireDigestMetadata: true });
        if (routeFailure) throw routeFailure.error;
        reach = { ...outcome, bytes: bytes.length };
      } else if (stage) {
        await readXcLattice(source, manifest, mapData, signal, undefined, stage.onRouteFrame);
      } else return null;
      const routeWeather = await stage?.publish();
      return { ...reach, ...routeWeather && { routeWeather }, reads, readBytes };
    } finally { await stage?.close(); }
  }
}
