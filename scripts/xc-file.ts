import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelId } from '@av/contracts';
import { XC_TILE_BYTES, xcFileKey } from '@av/contracts/xc-file';
import { AIRSPACE_TILE_ZOOM, airspaceTileKeys, createXcAirspaceIndex, decodeAirspaceMvtTile, type DecodedAirspaceTile, type XcAirspaceIndex } from '../packages/xc/src/index.js';
import { readBuildManifest, type BuildStore } from '../apps/archive/src/build-reader.js';
import { buildXcFile, readXcLattice, type XcManifest } from '../apps/archive/src/xc-file.js';
import { writeImmutable } from '../apps/batch/src/immutable-upload.js';
import { outlineForecastBuild, readBuildPlan } from '../apps/batch/src/parallel.js';
import { readPointer } from '../apps/batch/src/publication.js';
import type { ObjectStorage } from '../apps/batch/src/storage.js';
import { downloadForecastControlReceipts, forecastPlanSignal } from './forecast-control.js';
import { needsRouteWeather, pruneRouteWeather, stageRouteWeather } from './route-weather.js';

const XC_TILE_WARN_BYTES = Math.floor(XC_TILE_BYTES * 0.75);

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
  largestTileId?: string;
  steppedTiles?: readonly { readonly tile: string; readonly columns: number; readonly rows: number; readonly bytes: number }[];
  reads?: number;
  readBytes?: number;
  deleted?: number;
  routeWeather?: { objects: number; bytes: number } | 'unsupported layout' | 'unsupported inputs';
}

function warnLargeXcTile(
  model: ModelId,
  buildId: string,
  outcome: Pick<XcFileOutcome, 'largestTile' | 'largestTileId' | 'steppedTiles'>
): void {
  const stepped = outcome.steppedTiles ?? [];
  for (const tile of stepped) {
    const pct = Math.round((tile.bytes / XC_TILE_BYTES) * 100);
    console.log(`::warning::XC tile ${tile.tile} for ${model} ${buildId} stepped down to ${tile.columns}x${tile.rows} (${tile.bytes} B, ${pct}% of ${XC_TILE_BYTES} B)`);
  }
  if (outcome.largestTile !== undefined && outcome.largestTile > XC_TILE_WARN_BYTES) {
    const tile = outcome.largestTileId ?? 'unknown';
    if (!stepped.some(s => s.tile === tile)) {
      const pct = Math.round((outcome.largestTile / XC_TILE_BYTES) * 100);
      console.log(`::warning::XC tile ${tile} for ${model} ${buildId} is ${outcome.largestTile} B (${pct}% of ${XC_TILE_BYTES} B)`);
    }
  }
}

async function loadLocalAirspace(dir: string | undefined, allowNoAirspace = false): Promise<XcAirspaceIndex | undefined> {
  const resolved = dir?.trim();
  if (!resolved) {
    if (allowNoAirspace) return undefined;
    throw new Error('Missing airspace directory: set VITE_AIRSPACE or pass airspaceDir (or allowNoAirspace: true for synthetic tests)');
  }
  const keys = airspaceTileKeys(await readFile(join(resolved, 'tiles.json'), 'utf8'));
  const T = 1 << AIRSPACE_TILE_ZOOM;
  const map = new Map<number, DecodedAirspaceTile>();
  for (const key of keys) {
    const x = Math.floor(key / T), y = key % T;
    const bytes = await readFile(join(resolved, String(AIRSPACE_TILE_ZOOM), String(x), `${y}.pbf`));
    map.set(key, decodeAirspaceMvtTile(bytes));
  }
  return createXcAirspaceIndex(map);
}

interface XcFileOptions { airspaceDir?: string; allowNoAirspace?: boolean; signal?: AbortSignal }
interface XcBuild { manifest: XcManifest; mapData: NonNullable<XcManifest['mapData']>; store?: BuildStore }

/**
 * Writes the files of the planned build in `root` while its forecast run still publishes it, so that they are there
 * when it goes live. `writeXcFile` prunes, and writes what this leaves missing, once the pointer names the build.
 */
export async function writePlannedXcFile(store: ObjectStorage, model: ModelId, root: string, options: XcFileOptions = {}): Promise<XcFileOutcome> {
  const planPath = join(root, 'plan.json'), plan = await readBuildPlan(planPath);
  if (plan.model !== model) throw new Error('Forecast plan differs from the workflow model');
  const signal = forecastPlanSignal(plan, options.signal);
  return { buildId: plan.buildId, ...await writeMissing(store, model, plan.buildId, async () => {
    await downloadForecastControlReceipts(store, root, plan, signal);
    const { manifest, mapRoot } = await outlineForecastBuild(planPath, { out: root, store, signal });
    // The publisher stores this root itself.
    const get: BuildStore['get'] = async (key, ...args) => key === mapRoot.key ? { bytes: mapRoot.bytes, etag: '' } : store.get(key, ...args);
    return { manifest, mapData: manifest.mapData!, store: { head: (...args) => store.head(...args), get } };
  }, { ...options, signal }) };
}

/** Writes what is missing for a published build, the latest by default, and prunes the files of builds past retention. */
export async function writeXcFile(
  store: ObjectStorage,
  model: ModelId,
  options: XcFileOptions & { buildId?: string } = {}
): Promise<XcFileOutcome> {
  const { signal } = options, { pointer } = await readPointer(store, model, signal);
  if (!pointer) return { status: 'unavailable', reason: 'no pointer' };
  const buildId = options.buildId ?? pointer.latestBuildId;
  const row = pointer.retained.find(item => item.buildId === buildId);
  if (!row) throw new Error(`XC file build is not retained: ${buildId}`);
  const { mapData } = row;
  if (!mapData) return { status: 'unavailable', buildId, reason: 'no map data' };

  const outcome = await writeMissing(store, model, buildId,
    async () => ({ manifest: (await readBuildManifest(store, model, buildId, signal)).manifest, mapData }), options);
  const { pointer: current } = await readPointer(store, model, signal), key = xcFileKey(model, buildId);
  const retained = current?.retained.map(item => xcFileKey(model, item.buildId));
  const old = retained ? (await store.list(`xc/v1/${model}/`, signal)).map(obj => obj.key).filter(item => item !== key && !retained.includes(item)) : [];
  if (old.length) await store.delete(old, signal);
  const retired = current ? await pruneRouteWeather(store, pointer, current, buildId, signal) : 0;
  return { ...outcome, buildId, deleted: old.length + retired };
}

/** Share verified weather reads between the XC reach file and the optional route inputs. Either file can resume alone. */
async function writeMissing(store: ObjectStorage, model: ModelId, buildId: string, read: () => Promise<XcBuild>, options: XcFileOptions): Promise<XcFileOutcome> {
  const { signal } = options, key = xcFileKey(model, buildId), hasXc = !!await store.head(key, signal);
  // Keep the shared solve alive on a route-only failure. Report it once reach is durable.
  let routeFailure: { error: unknown } | undefined;
  function deferRouteFailure(error: unknown) {
    signal?.throwIfAborted();
    if (hasXc) throw error;
    routeFailure = { error };
    return undefined;
  }
  const capture = await needsRouteWeather(store, model, buildId, hasXc, signal).catch(deferRouteFailure);
  return { status: hasXc ? 'present' : 'written', ...!hasXc || capture ? await write() : null };

  async function write() {
    const airspaceDir = options.airspaceDir
      ?? (options.allowNoAirspace ? undefined : process.env.VITE_AIRSPACE ? join('output/airspace', process.env.VITE_AIRSPACE) : undefined);
    const [{ manifest, mapData, store: inputs = store }, airspace] = await Promise.all([
      read(),
      hasXc ? undefined : loadLocalAirspace(airspaceDir, Boolean(options.allowNoAirspace))
    ]);
    let reads = 0, readBytes = 0;
    const source: BuildStore = {
      head: (...args) => inputs.head(...args),
      async get(...args) {
        const object = await inputs.get(...args);
        reads++; readBytes += object?.bytes.byteLength ?? 0;
        return object;
      }
    };
    const stage = capture ? await stageRouteWeather(store, manifest, mapData, signal).catch(deferRouteFailure) : undefined;
    try {
      let reach;
      if (!hasXc) {
        const { bytes, ...outcome } = await buildXcFile(source, manifest, mapData, signal, airspace, stage && (async (...args) => {
          if (!routeFailure) await stage.onRouteFrame(...args).catch(deferRouteFailure);
        }));
        await writeImmutable(store, key, bytes, { contentType: 'application/octet-stream', signal, requireDigestMetadata: true });
        warnLargeXcTile(model, buildId, outcome);
        if (routeFailure) throw routeFailure.error;
        reach = { ...outcome, bytes: bytes.length };
      } else if (stage) {
        await readXcLattice(source, manifest, mapData, signal, undefined, stage.onRouteFrame);
      }
      const routeWeather: XcFileOutcome['routeWeather'] = stage ? await stage.publish() ?? 'unsupported inputs' : 'unsupported layout';
      return { ...reach, ...capture && { routeWeather }, reads, readBytes };
    } finally { await stage?.close(); }
  }
}
