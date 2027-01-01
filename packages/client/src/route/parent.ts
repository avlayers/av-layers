import { assessHour, checkedHour, completeHourChecks, type HourAssessment } from '../client-assessment.ts';
import type { RequestPriority } from '../client-request-scheduler.ts';
import type { ApiClient } from '../client-api.ts';
import type { FrameSample, GeoPoint, PinnedBuild } from '../client-types.ts';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import { isForcingCycle, type ModelId } from '@av/contracts/publication';
import { lruSet } from '../client-lru.ts';
import { arrivalInterval, intervalFields } from './hazards.ts';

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
  /** A different trailing rain/gust interval at the pilot's ETA, or missing coverage. */
  interval?: ReturnType<typeof intervalFields> & { validMs: number | null; assessment: HourAssessment | null; snapshotComplete: boolean };
}

export const parentLayers = ['star-rating', 'star-rating-reason', 'storm-level', 'wind-gust-10m', 'precip-rate', 'cape-jkg'] as const;
/** Parent /samples pages in flight per route: a slow line fits the 3 s deadline, and the API counts requests per address. */
const PARENT_READS = 4;
const isOffline = () => (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;
const pinned = new WeakMap<PinnedBuild, PinnedBuild[]>();
const held = new WeakMap<PinnedBuild, Map<string, ParentReading>>();
const option = (model: unknown) => MODEL_OPTIONS.find(o => o.modelId === model);

async function parents(api: ParentReader | undefined, child: PinnedBuild, model: ModelId, forcing: string | null, signal: AbortSignal, withdrawn: (id: string) => boolean, priority: RequestPriority, now: () => number) {
  const cached = pinned.get(child);
  if (cached?.every(b => b.expiresAtMs > now() && !withdrawn(b.manifest.buildId))) return cached;
  if (!api?.latest) return [];
  const request = { signal, priority };
  const current = await api.latest(model, request);
  signal.throwIfAborted();
  const builds = [current];
  if (forcing && Date.parse(current.manifest.cycle) !== Date.parse(forcing)) {
    const run = current.retained?.find(r => Date.parse(r.cycle) === Date.parse(forcing) && Date.parse(r.expiresAt) > now()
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
export async function parentLookup(api: ParentReader, child: PinnedBuild, signal: AbortSignal, blocked?: ReadonlyMap<string, unknown>, mode?: 'held' | { io: AbortSignal; now?: () => number; wait<T>(request: Promise<T>): Promise<T | null> }) {
  const route = mode === 'held' ? undefined : mode;
  const { source, cycle } = child.manifest, now = route?.now ?? Date.now;
  const parent = option(source?.forcingModel);
  if (!parent || parent.modelId === child.manifest.model) return null;
  const forcing = isForcingCycle(source.forcingCycle, cycle) ? source.forcingCycle : null;
  const unknown: ParentReading = { model: parent.label, child: option(child.manifest.model)!.label, forcing, cycle: null, exactForcing: false, assessment: null, gustType: '', state: 'unknown' };
  signal.throwIfAborted();
  const offline = isOffline();
  const withdrawn = (id: string) => !!(blocked?.has(id) || api.isWithdrawn?.(parent.modelId, id));
  const io = route?.io ?? signal, priority: RequestPriority = route ? 'foreground' : 'background';
  const wait = route?.wait ?? (<T>(request: Promise<T>) => request.catch(() => null));
  const builds = offline ? pinned.get(child) ?? [] : await wait(parents(mode === 'held' ? undefined : api, child, parent.modelId, forcing, io, withdrawn, priority, now)) ?? [];
  signal.throwIfAborted();
  if (mode === 'held' && !offline && !builds.length) return null;
  const runs = builds.map(build => ({
    build, wanted: parentLayers.filter(layer => build.manifest.layers.includes(layer)),
    frames: new Map(build.manifest.frames.map(frame => [Date.parse(frame.validTime), frame.id])),
  }));
  const lookup = ({ lat, lon, validMs, pinnedTo }: GeoPoint & { validMs: number; pinnedTo?: PinnedBuild }) => {
    const key = `${lat},${lon}/${validMs}`;
    for (const { build, frames, wanted } of runs) {
      if (pinnedTo && pinnedTo !== build) continue;
      const frame = frames.get(validMs);
      if (build.expiresAtMs <= now() || withdrawn(build.manifest.buildId) || !frame || !wanted.length || !withinGeographicBounds(lat, lon, build.manifest.descriptors.bounds)) continue;
      const saved = held.get(build) ?? new Map<string, ParentReading>();
      const reading = saved.get(key);
      if (reading || offline) return { reading: reading ?? unknown, cached: build };
      held.set(build, saved);
      const accept = (hit?: FrameSample): ParentReading => {
        if (!hit || hit.id !== frame || io.aborted || build.expiresAtMs <= now() || withdrawn(build.manifest.buildId)) return unknown;
        const result = parentReading(unknown, build, hit);
        lruSet(saved, key, result, MAX_SAMPLE_POINTS * 4);
        return result;
      };
      const request = { frames: [frame], layers: wanted, signal: io, priority };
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

type ParentPoint = GeoPoint & { validMs: number };
type Lookup = NonNullable<Awaited<ReturnType<typeof parentLookup>>>['lookup'];
type Check = ReturnType<Lookup> & { location: ParentPoint };

/** Held readings for `locations` when the device is offline (the app's saved packs); the server has none. */
export type HeldParent = (child: PinnedBuild, locations: readonly ParentPoint[], readings: ParentReading[], signal: AbortSignal) => Promise<ParentReading[]>;

/** Hourly profile, with offline fallback and withdrawal updates while the planner is open. */
export function readParent(api: ParentReader, child: PinnedBuild, locations: readonly ParentPoint[], signal: AbortSignal,
  invalidate?: (next: ParentReading[]) => void, savedPack?: HeldParent, onIncomplete?: () => void) {
  return parentBatch(api, child, locations, signal, { invalidate, savedPack, onIncomplete });
}

/** Compare each snapshot with the rain and gust interval at arrival on the same parent build. */
export function readParentAtEta(api: ParentReader, child: PinnedBuild, locations: readonly (ParentPoint & { etaMs: number })[],
  signal: AbortSignal, now: () => number) {
  return parentBatch(api, child, locations, signal, { now, expand: (lookup, checks) => parentIntervals(locations, lookup, checks) });
}

function parentIntervals(locations: readonly (ParentPoint & { etaMs: number })[], lookup: Lookup, checks: Check[]) {
  const intervals = new Map<number, { index: number; support: ReturnType<typeof intervalFields>; validMs: number | null }>();
  locations.forEach(({ lat, lon, validMs, etaMs }, i) => {
    if (!Number.isFinite(etaMs)) return;
    const build = checks[i]!.build ?? checks[i]!.cached;
    if (!build) return;
    const support = intervalFields(build);
    if (!support.precipTrailing && !support.gustTrailing) return;
    const frame = arrivalInterval(build.manifest.frames, etaMs, validMs);
    const time = frame ? Date.parse(frame.validTime) : null;
    if (time === validMs) return;
    const index = time === null ? -1 : checks.length;
    if (time !== null) {
      checks.push({ ...lookup({ lat, lon, validMs: time, pinnedTo: build }), location: locations[i]! });
    }
    intervals.set(i, { index, support, validMs: time });
  });
  return (result: ParentReading[]) => {
    for (const [i, { index, support, validMs }] of intervals) {
      const assessment = result[index]?.assessment ?? null;
      const snapshot = result[i]!.assessment;
      const snapshotComplete = !!snapshot && completeHourChecks(snapshot);
      result[i] = { ...result[i]!, interval: { ...support, validMs, assessment, snapshotComplete } };
    }
    result.length = locations.length;
  };
}

interface BatchOptions {
  now?: () => number;
  expand?: (lookup: Lookup, checks: Check[]) => (readings: ParentReading[]) => void;
  invalidate?: ((next: ParentReading[]) => void) | undefined;
  savedPack?: HeldParent | undefined;
  onIncomplete?: (() => void) | undefined;
}

/** Batch route locations by pinned parent and exact hour, preserving the order of the profile. */
async function parentBatch(api: ParentReader, child: PinnedBuild, locations: readonly ParentPoint[], signal: AbortSignal,
  { now = Date.now, expand, invalidate, savedPack, onIncomplete }: BatchOptions) {
  const io = AbortSignal.any([signal, AbortSignal.timeout(3_000)]);
  // A route has one I/O deadline. Withdrawal watches live until its caller leaves.
  const stopped = new Promise<null>(resolve => { io.addEventListener('abort', () => resolve(null), { once: true }); });
  let failed = false;
  const wait = <T>(request: Promise<T>) => Promise.race([request, stopped]).catch(() => { failed = true; return null; });
  const parent = await parentLookup(api, child, signal, undefined, { io, wait, now });
  if (!parent) return [];
  const checks = locations.map(location => ({ ...parent.lookup(location), location }));
  const mergeIntervals = expand?.(parent.lookup, checks);
  const finish = (result: ParentReading[]) => {
    mergeIntervals?.(result);
    parent.finish(result, invalidate);
    if (failed || io.aborted) onIncomplete?.();
    return result;
  };
  const readings = checks.map(c => c.reading);
  if (savedPack && isOffline() && readings.some(r => !r.assessment)) {
    const saved = await wait(savedPack(child, locations, readings, io));
    return finish(saved ?? readings.slice());
  }
  const groups = new Map<string, Map<string, RoutePoint>>();
  for (const [index, { build, request }] of checks.entries()) {
    if (!build) continue;
    const { lat, lon } = checks[index]!.location;
    const group = build.manifest.buildId + '/' + request.frames[0];
    const points = groups.get(group) ?? new Map<string, RoutePoint>();
    const key = lat + ',' + lon;
    const point = points.get(key) ?? { lat, lon, indices: [] };
    point.indices.push(index);
    points.set(key, point);
    groups.set(group, points);
  }
  const pages: { build: PinnedBuild; request: Check['request']; page: RoutePoint[] }[] = [];
  for (const points of groups.values()) {
    const list = [...points.values()];
    const { build, request } = checks[list[0]!.indices[0]!]!;
    if (!build || !api.samples) continue;
    const limit = Math.min(MAX_SAMPLE_POINTS, Math.floor(build.manifest.descriptors.maxSampleValues / request.layers.length));
    for (let i = 0; limit >= 1 && i < list.length; i += limit) pages.push({ build, request, page: list.slice(i, i + limit) });
  }
  const queue = pages.values();
  const reader = async () => {
    for (const { build, request, page } of queue) {
      if (io.aborted) return;
      if (parent.withdrawn(build.manifest.buildId)) continue;
      try {
        const result = await wait(api.samples!(build, { ...request, points: page }));
        if (!result) continue;
        for (const { index, sample } of result.points) {
          const indices = page[index]!.indices;
          const reading = checks[indices[0]!]!.accept!(sample.frames[0]);
          for (const at of indices) readings[at] = reading;
        }
      } catch { signal.throwIfAborted(); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARENT_READS, pages.length) }, reader));
  return finish(readings);
}
