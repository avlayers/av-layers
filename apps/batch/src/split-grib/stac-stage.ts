import { access, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseFields, parseProduct } from '@azohra/meteo.grib';
import pLimit from 'p-limit';
import { writeFileAtomic } from '../local-file.js';
import { splitGribFieldUrl } from './fields.js';
import { fixedSurfaceValue } from './grib.js';
import type { SplitSource } from './source.js';
import { createStacResolver, readAllMessages, readUniformMessages, stacAssetKey, type StacOptions } from './stac.js';

/** MeteoSwiss objects in flight per session: each holds up to one object's selected levels (about 85 MB for ICON-CH1). */
const STAC_OBJECT_CONCURRENCY = 2;
/** STAC lookups in flight per session, so a frame's burst stays gentle on the MeteoSwiss API across 24 shards. */
const STAC_LOOKUP_CONCURRENCY = 4;

interface StacStageStats { downloads: number; downloadedBytes: number; downloadMs: number; stacSearchMs: number }

/**
 * Stages MeteoSwiss objects into the split-GRIB message cache: each object is read once per session, split into its
 * messages, and written per message key, so the per-level loads read the cache as for any other source. At most
 * STAC_OBJECT_CONCURRENCY objects are read at once to bound memory; URL lookups have their own limit.
 */
export function createStacStager(source: SplitSource, cycle: string, options: StacOptions & {
  readonly cachePath: (key: string) => string;
  readonly stats: StacStageStats;
}) {
  const stac = source.upstream.stac!;
  const { cachePath, stats, ...read } = options;
  const resolver = createStacResolver(source, cycle, read);
  const reads = new Map<string, Promise<void>>(), fetched = new Set<string>();
  const withSlot = pLimit(STAC_OBJECT_CONCURRENCY), withLookup = pLimit(STAC_LOOKUP_CONCURRENCY);
  const combineSignal = (signal?: AbortSignal): AbortSignal | undefined =>
    signal && read.signal ? AbortSignal.any([read.signal, signal]) : signal ?? read.signal;
  const raceAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (!signal) return promise;
    signal.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        value => { signal.removeEventListener('abort', onAbort); resolve(value); },
        error => { signal.removeEventListener('abort', onAbort); reject(error); }
      );
    });
  };
  const keep = async (key: string, message: Uint8Array, signal?: AbortSignal): Promise<void> => {
    signal?.throwIfAborted();
    const path = cachePath(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, message, signal);
    fetched.add(key);
  };
  const lookup = async (href: () => Promise<string>, signal?: AbortSignal): Promise<string> => {
    signal?.throwIfAborted();
    const started = performance.now();
    try {
      return await raceAbort(withLookup(() => {
        signal?.throwIfAborted();
        return href();
      }), signal);
    } finally { stats.stacSearchMs += performance.now() - started; }
  };
  const transfer = async (work: () => Promise<{ bytes: number }>): Promise<void> => {
    const started = performance.now();
    const { bytes } = await work();
    stats.downloads += 1;
    stats.downloadedBytes += bytes;
    stats.downloadMs += performance.now() - started;
  };

  /** A constants file: keep each message a source spec names, at its time-invariant key. */
  const readConstants = async (vertical: boolean): Promise<void> => {
    const href = await lookup(() => resolver.asset(vertical ? stac.verticalConstants : stac.horizontalConstants), read.signal);
    const constants = Object.values(source.specs).filter(spec => spec.kind === 'time-invariant');
    const needed = new Set((vertical ? source.halfLevels.map(level => ({ field: source.fields.halfLevelHeight!, level }))
      : constants.filter(spec => spec.field !== source.fields.halfLevelHeight).map(spec => ({ field: spec.field, level: null })))
      .map(({ field, level }) => splitGribFieldUrl(source, field, cycle, { level })));
    const written = new Set<string>();
    await withSlot(() => {
      read.signal?.throwIfAborted();
      return transfer(async () => {
        const { messages, bytes } = await readAllMessages(href, read);
        for (const message of messages) {
          const [parsed] = parseFields(message), product = parsed && parseProduct(parsed.section4);
          const spec = product && constants.find(candidate => candidate.discipline === parsed.discipline
            && candidate.parameterCategory === product.parameterCategory && candidate.parameterNumber === product.parameterNumber
            && candidate.firstFixedSurfaceType === product.typeOfFirstFixedSurface);
          if (!spec) continue;
          const isHalfLevel = spec.field === source.fields.halfLevelHeight;
          const level = isHalfLevel
            ? fixedSurfaceValue(product.scaleFactorOfFirstFixedSurface, product.scaledValueOfFirstFixedSurface)
            : null;
          if (isHalfLevel && (level === null || !source.halfLevels.includes(level))) continue;
          const key = splitGribFieldUrl(source, spec.field, cycle, { level });
          if (!needed.has(key)) continue;
          if (written.has(key)) throw new Error(`MeteoSwiss constants hold two messages for ${key}`);
          await keep(key, message, read.signal);
          written.add(key);
        }
        return { bytes };
      });
    });
    const absent = [...needed].filter(key => !written.has(key));
    if (absent.length) throw new Error(`MeteoSwiss constants lack ${absent.slice(0, 3).join(', ')}`);
  };

  /** One step's object of a field: only the levels the source keeps, read as parallel ranges. */
  const readStep = async (field: string, hour: number, stageSignal?: AbortSignal): Promise<void> => {
    const kind = source.specs[field]!.kind;
    const levels = kind === 'model-level' ? source.modelLevels : kind === 'half-level' ? source.halfLevels : [null];
    const count = kind === 'model-level' ? stac.levelCount : kind === 'half-level' ? stac.levelCount + 1 : 1;
    const href = await lookup(() => resolver.object(field, hour), stageSignal);
    const stageRead: StacOptions = stageSignal === read.signal ? read : { ...read, signal: stageSignal };
    await withSlot(() => {
      stageSignal?.throwIfAborted();
      return transfer(async () => {
        const { messages, bytes } = await readUniformMessages(href, count, levels.map(level => level === null ? 0 : level - 1), stageRead);
        for (const level of levels) {
          await keep(splitGribFieldUrl(source, field, cycle, { hour, level }), messages.get(level === null ? 0 : level - 1)!, stageSignal);
        }
        return { bytes };
      });
    });
  };

  return {
    /** Makes `key` (a message of `field` at `hour`) readable from the cache, reading its object if this session hasn't. */
    async stage(field: string, hour: number, key: string, signal?: AbortSignal): Promise<void> {
      const stageSignal = combineSignal(signal);
      stageSignal?.throwIfAborted();
      if (await access(cachePath(key)).then(() => true, () => false)) return;
      stageSignal?.throwIfAborted();
      const objectKey = key.split('#')[0]!;
      let pending = reads.get(objectKey);
      if (!pending) {
        const constant = source.specs[field]!.kind === 'time-invariant';
        pending = (constant ? readConstants(objectKey === stacAssetKey(stac, stac.verticalConstants)) : readStep(field, hour, stageSignal))
          .catch(error => { reads.delete(objectKey); throw error; });
        reads.set(objectKey, pending);
      }
      await pending;
    },
    /** True for a message this session wrote: it was downloaded, not reused. */
    fetched: (key: string): boolean => fetched.has(key)
  };
}
