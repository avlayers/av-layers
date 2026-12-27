import { assessHour, checkedHour, type HourAssessment } from '../client-assessment.ts';
import type { ApiClient } from '../client-api.ts';
import type { FrameSample, GeoPoint, PinnedBuild } from '../client-types.ts';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import { isForcingCycle, type ModelId } from '@av/contracts/publication';
import { lruSet } from '../client-lru.ts';

export type ParentReader = Partial<Pick<ApiClient, 'latest' | 'sample' | 'run' | 'samples' | 'isWithdrawn' | 'onWithdrawal'>>;
export interface ParentReading {
  buildId?: string;
  model: string;
  child: string;
  forcing: string | null;
  cycle: string | null;
  /** True when the comparison build matches the child's exact forcing cycle rather than a later fallback run. */
  exactForcing: boolean;
  assessment: HourAssessment | null;
  gustType: string;
  state: ReturnType<typeof checkedHour>;
}

export const parentLayers = ['star-rating', 'star-rating-reason', 'storm-level', 'wind-gust-10m', 'precip-rate', 'cape-jkg'] as const;
const pinned = new WeakMap<PinnedBuild, PinnedBuild[]>();
const held = new WeakMap<PinnedBuild, Map<string, ParentReading>>();
/** The browser says it is offline; a server has no `navigator.onLine`. */
const offlineNow = () => (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;
const option = (model: unknown) => MODEL_OPTIONS.find(o => o.modelId === model);

async function parents(api: ParentReader, child: PinnedBuild, model: ModelId, forcing: string | null, signal: AbortSignal, withdrawn: (id: string) => boolean) {
  const cached = pinned.get(child);
  if (cached?.every(b => b.expiresAtMs > Date.now() && !withdrawn(b.manifest.buildId))) return cached;
  if (!api.latest) return [];
  const request = { signal, priority: 'background' as const };
  const current = await api.latest(model, request);
  const builds = [current];
  if (forcing && Date.parse(current.manifest.cycle) !== Date.parse(forcing)) {
    const run = current.retained?.find(r => Date.parse(r.cycle) === Date.parse(forcing) && Date.parse(r.expiresAt) > Date.now()
      && (!current.rolledBackFrom?.includes(r.buildId) || withdrawn(current.manifest.buildId)) && !withdrawn(r.buildId));
    if (run && api.run) {
      const exact = await api.run(model, run.buildId, request).catch(() => null);
      if (exact && Date.parse(exact.manifest.cycle) === Date.parse(forcing)) builds.unshift(exact);
    }
  }
  signal.throwIfAborted();
  const eligible = builds.filter(b => !withdrawn(b.manifest.buildId));
  if (eligible.length) pinned.set(child, eligible);
  return eligible;
}

/** Pin the comparison once. Each lookup returns either held evidence or one exact-frame request. */
export async function parentLookup(api: ParentReader, child: PinnedBuild, signal: AbortSignal, blocked?: ReadonlyMap<string, unknown>) {
  const { source, cycle } = child.manifest;
  const parent = option(source?.forcingModel);
  if (!parent || parent.modelId === child.manifest.model) return null;
  const forcing = isForcingCycle(source.forcingCycle, cycle) ? source.forcingCycle : null;
  const unknown: ParentReading = { model: parent.label, child: option(child.manifest.model)!.label, forcing, cycle: null, exactForcing: false, assessment: null, gustType: '', state: 'unknown' };
  signal.throwIfAborted();
  const offline = offlineNow();
  const withdrawn = (id: string) => !!(blocked?.has(id) || api.isWithdrawn?.(parent.modelId, id));
  const builds = offline ? pinned.get(child) ?? [] : await parents(api, child, parent.modelId, forcing, signal, withdrawn).catch(() => []);
  signal.throwIfAborted();
  const runs = builds.map(build => ({
    build, wanted: parentLayers.filter(layer => build.manifest.layers.includes(layer)),
    frames: new Map(build.manifest.frames.map(frame => [Date.parse(frame.validTime), frame.id])),
  }));
  const lookup = ({ lat, lon, validMs }: GeoPoint & { validMs: number }) => {
    const key = `${lat},${lon}/${validMs}`;
    for (const { build, frames, wanted } of runs) {
      const frame = frames.get(validMs);
      if (build.expiresAtMs <= Date.now() || withdrawn(build.manifest.buildId) || !frame || !wanted.length || !withinGeographicBounds(lat, lon, build.manifest.descriptors.bounds)) continue;
      const saved = held.get(build) ?? new Map<string, ParentReading>();
      const reading = saved.get(key);
      if (reading || offline) return { reading: reading ?? unknown };
      held.set(build, saved);
      const accept = (hit?: FrameSample): ParentReading => {
        if (!hit || hit.id !== frame || signal.aborted || build.expiresAtMs <= Date.now() || withdrawn(build.manifest.buildId)) return unknown;
        const result = parentReading(unknown, build, hit);
        lruSet(saved, key, result, MAX_SAMPLE_POINTS * 4);
        return result;
      };
      const request = { frames: [frame], layers: wanted, signal, priority: 'background' as const };
      return { reading: unknown, build, request, accept };
    }
    return { reading: unknown };
  };
  // A rollback can arrive while a later route page or a saved point is loading.
  const finish = (readings: ParentReading[], invalidate?: (next: ParentReading[]) => void) => {
    signal.throwIfAborted();
    const stale = (r: ParentReading) => r.buildId && withdrawn(r.buildId);
    for (const [index, reading] of readings.entries()) if (stale(reading)) readings[index] = unknown;
    if (invalidate && api.onWithdrawal && readings.some(r => r.buildId)) {
      const stop = api.onWithdrawal(model => {
        if ((model && model !== parent.modelId) || !readings.some(stale)) return;
        stop();
        invalidate(readings.map(r => stale(r) ? unknown : r));
      });
      signal.addEventListener('abort', stop, { once: true });
    }
    return readings;
  };
  return { lookup, finish, withdrawn };
}

export function parentReading(unknown: ParentReading, build: PinnedBuild, hit: FrameSample): ParentReading {
  const assessment = assessHour(hit, build);
  const support = build.manifest.descriptors.layers['wind-gust-10m']?.timeSupport;
  const gustType = support === 'interval-maximum' ? 'Max gust' : support === 'valid-time' ? 'Gust sample' : 'Gust';
  const exactForcing = unknown.forcing !== null && Date.parse(build.manifest.cycle) === Date.parse(unknown.forcing);
  return { ...unknown, buildId: build.manifest.buildId, cycle: build.manifest.cycle, exactForcing, assessment, gustType, state: checkedHour(assessment) };
}

interface RoutePoint extends GeoPoint { indices: number[] }

/** Held readings for `locations` when the device is offline (the app's saved packs); the server has none. */
export type HeldParent = (child: PinnedBuild, locations: readonly (GeoPoint & { validMs: number })[], readings: ParentReading[], signal: AbortSignal) => Promise<ParentReading[]>;

/** Batch route locations by pinned parent and exact hour, preserving the order of the profile. */
export async function readParent(api: ParentReader, child: PinnedBuild, locations: readonly (GeoPoint & { validMs: number })[], signal: AbortSignal, invalidate?: (next: ParentReading[]) => void, savedPack?: HeldParent) {
  const parent = await parentLookup(api, child, signal);
  if (!parent) return [];
  const checks = locations.map(parent.lookup), readings = checks.map(c => c.reading);
  if (savedPack && offlineNow() && readings.some(r => !r.assessment)) {
    const saved = await savedPack(child, locations, readings, signal).catch(() => readings);
    return parent.finish(saved, invalidate);
  }
  const groups = new Map<string, Map<string, RoutePoint>>();
  for (const [index, { build, request }] of checks.entries()) {
    if (!build) continue;
    const { lat, lon } = locations[index]!;
    const group = build.manifest.buildId + '/' + request.frames[0];
    const points = groups.get(group) ?? new Map<string, RoutePoint>();
    const key = lat + ',' + lon;
    const point = points.get(key) ?? { lat, lon, indices: [] };
    point.indices.push(index);
    points.set(key, point);
    groups.set(group, points);
  }
  // Hours are read together; an hour's pages in turn.
  await Promise.all([...groups.values()].map(async points => {
    const list = [...points.values()];
    const { build, request } = checks[list[0]!.indices[0]!]!;
    if (!build || !api.samples) return;
    const limit = Math.min(MAX_SAMPLE_POINTS, Math.floor(build.manifest.descriptors.maxSampleValues / request.layers.length));
    if (limit < 1) return;
    for (let i = 0; i < list.length; i += limit) {
      signal.throwIfAborted();
      if (parent.withdrawn(build.manifest.buildId)) break;
      const page = list.slice(i, i + limit);
      try {
        const result = await api.samples(build, { ...request, points: page });
        for (const { index, sample } of result.points) {
          const indices = page[index]!.indices;
          const reading = checks[indices[0]!]!.accept!(sample.frames[0]);
          for (const at of indices) readings[at] = reading;
        }
      } catch { signal.throwIfAborted(); }
    }
  }));
  return parent.finish(readings, invalidate);
}
