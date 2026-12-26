import { access, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseFields, parseProduct } from '@azohra/meteo.grib';
import { writeFileAtomic } from '../local-file.js';
import { splitGribFieldUrl } from './fields.js';
import type { SplitSource } from './source.js';
import { createStacResolver, readAllMessages, readUniformMessages, stacAssetKey, type StacOptions } from './stac.js';

/** MeteoSwiss objects in flight per session: each holds up to one object's selected levels (about 85 MB for ICON-CH1). */
const STAC_OBJECT_CONCURRENCY = 2;
/** STAC lookups in flight per session, so a frame's burst stays gentle on the MeteoSwiss API across 24 shards. */
const STAC_LOOKUP_CONCURRENCY = 4;

/** At most `count` calls of the returned wrapper run at once; the rest wait in order. */
function limiter(count: number) {
  let free = count;
  const waiters: (() => void)[] = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    while (free === 0) await new Promise<void>(resolve => waiters.push(resolve));
    free -= 1;
    try { return await work(); } finally { free += 1; waiters.shift()?.(); }
  };
}

export interface StacStageStats { downloads: number; downloadedBytes: number; downloadMs: number; stacSearchMs: number }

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
  const withSlot = limiter(STAC_OBJECT_CONCURRENCY), withLookup = limiter(STAC_LOOKUP_CONCURRENCY);
  const keep = async (key: string, message: Uint8Array): Promise<void> => {
    const path = cachePath(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, message, read.signal);
    fetched.add(key);
  };
  const lookup = async (href: () => Promise<string>): Promise<string> => {
    const started = performance.now();
    try { return await withLookup(href); } finally { stats.stacSearchMs += performance.now() - started; }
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
    const href = await lookup(() => resolver.asset(vertical ? stac.verticalConstants : stac.horizontalConstants));
    const constants = Object.values(source.specs).filter(spec => spec.kind === 'time-invariant');
    const needed = new Set((vertical ? source.halfLevels.map(level => ({ field: source.fields.halfLevelHeight!, level }))
      : constants.filter(spec => spec.field !== source.fields.halfLevelHeight).map(spec => ({ field: spec.field, level: null })))
      .map(({ field, level }) => splitGribFieldUrl(source, field, cycle, { level })));
    const written = new Set<string>();
    await withSlot(() => transfer(async () => {
      const { messages, bytes } = await readAllMessages(href, read);
      for (const message of messages) {
        const [parsed] = parseFields(message), product = parsed && parseProduct(parsed.section4);
        const spec = product && constants.find(candidate => candidate.discipline === parsed.discipline
          && candidate.parameterCategory === product.parameterCategory && candidate.parameterNumber === product.parameterNumber
          && candidate.firstFixedSurfaceType === product.typeOfFirstFixedSurface);
        if (!spec) continue;
        const level = spec.field === source.fields.halfLevelHeight ? product.scaledValueOfFirstFixedSurface : null;
        if (level !== null && !source.halfLevels.includes(level!)) continue;
        const key = splitGribFieldUrl(source, spec.field, cycle, { level: level ?? null });
        if (!needed.has(key)) continue;
        if (written.has(key)) throw new Error(`MeteoSwiss constants hold two messages for ${key}`);
        await keep(key, message);
        written.add(key);
      }
      return { bytes };
    }));
    const absent = [...needed].filter(key => !written.has(key));
    if (absent.length) throw new Error(`MeteoSwiss constants lack ${absent.slice(0, 3).join(', ')}`);
  };

  /** One step's object of a field: only the levels the source keeps, read as parallel ranges. */
  const readStep = async (field: string, hour: number): Promise<void> => {
    const kind = source.specs[field]!.kind;
    const levels = kind === 'model-level' ? source.modelLevels : kind === 'half-level' ? source.halfLevels : [null];
    const count = kind === 'model-level' ? stac.levelCount : kind === 'half-level' ? stac.levelCount + 1 : 1;
    const href = await lookup(() => resolver.object(field, hour));
    await withSlot(() => transfer(async () => {
      const { messages, bytes } = await readUniformMessages(href, count, levels.map(level => level === null ? 0 : level - 1), read);
      for (const level of levels) await keep(splitGribFieldUrl(source, field, cycle, { hour, level }), messages.get(level === null ? 0 : level - 1)!);
      return { bytes };
    }));
  };

  return {
    /** Makes `key` (a message of `field` at `hour`) readable from the cache, reading its object if this session hasn't. */
    async stage(field: string, hour: number, key: string): Promise<void> {
      if (await access(cachePath(key)).then(() => true, () => false)) return;
      const objectKey = key.split('#')[0]!;
      let pending = reads.get(objectKey);
      if (!pending) {
        const constant = source.specs[field]!.kind === 'time-invariant';
        pending = (constant ? readConstants(objectKey === stacAssetKey(stac, stac.verticalConstants)) : readStep(field, hour))
          .catch(error => { reads.delete(objectKey); throw error; });
        reads.set(objectKey, pending);
      }
      await pending;
    },
    /** True for a message this session wrote: it was downloaded, not reused. */
    fetched: (key: string): boolean => fetched.has(key)
  };
}

export type StacStager = ReturnType<typeof createStacStager>;
