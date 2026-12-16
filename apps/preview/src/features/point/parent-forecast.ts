import { assessHour, checkedHour, type ApiClient, type FrameSample, type GeoPoint, type HourAssessment, type PinnedBuild } from '@av/client';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import { isForcingCycle, type ModelId } from '@av/contracts/publication';
import { lruSet } from '../../platform/lru';

type Reader = Partial<Pick<ApiClient, 'latest' | 'sample' | 'run' | 'samples'>>;
export interface ParentRequest {
  api: Reader;
  cold?: () => Promise<typeof import('../packs/held-parent').fromPack>;
  child: PinnedBuild;
  point: GeoPoint;
  validMs: number;
}

export interface ParentReading {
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
const option = (model: unknown) => MODEL_OPTIONS.find(o => o.modelId === model);

async function parents(api: Reader, child: PinnedBuild, model: ModelId, forcing: string | null, signal: AbortSignal) {
  const cached = pinned.get(child);
  if (cached?.every(b => b.expiresAtMs > Date.now())) return cached;
  if (!api.latest) return [];
  const request = { signal, priority: 'background' as const };
  const current = await api.latest(model, request);
  const builds = [current];
  if (forcing && Date.parse(current.manifest.cycle) !== Date.parse(forcing)) {
    const run = current.retained?.find(r => Date.parse(r.cycle) === Date.parse(forcing) && Date.parse(r.expiresAt) > Date.now());
    if (run && api.run) {
      const exact = await api.run(model, run.buildId, request).catch(() => null);
      if (exact && Date.parse(exact.manifest.cycle) === Date.parse(forcing)) builds.unshift(exact);
    }
  }
  signal.throwIfAborted();
  pinned.set(child, builds);
  return builds;
}

/** Pin the comparison once. Each lookup returns either held evidence or one exact-frame request. */
export async function parentLookup(api: Reader, child: PinnedBuild, signal: AbortSignal) {
  const { source, cycle } = child.manifest;
  const parent = option(source?.forcingModel);
  if (!parent || parent.modelId === child.manifest.model) return null;
  const forcing = isForcingCycle(source.forcingCycle, cycle) ? source.forcingCycle : null;
  const unknown: ParentReading = { model: parent.label, child: option(child.manifest.model)!.label, forcing, cycle: null, exactForcing: false, assessment: null, gustType: '', state: 'unknown' };
  signal.throwIfAborted();
  const offline = globalThis.navigator?.onLine === false;
  const builds = offline ? pinned.get(child) ?? [] : await parents(api, child, parent.modelId, forcing, signal).catch(() => []);
  signal.throwIfAborted();
  const runs = builds.map(build => ({
    build, wanted: parentLayers.filter(layer => build.manifest.layers.includes(layer)),
    frames: new Map(build.manifest.frames.map(frame => [Date.parse(frame.validTime), frame.id])),
  }));
  return ({ lat, lon, validMs }: GeoPoint & { validMs: number }) => {
    const key = `${lat},${lon}/${validMs}`;
    for (const { build, frames, wanted } of runs) {
      const frame = frames.get(validMs);
      if (build.expiresAtMs <= Date.now() || !frame || !wanted.length || !withinGeographicBounds(lat, lon, build.manifest.descriptors.bounds)) continue;
      const saved = held.get(build) ?? new Map<string, ParentReading>();
      const reading = saved.get(key);
      if (reading || offline) return { reading: reading ?? unknown };
      held.set(build, saved);
      const accept = (hit?: FrameSample): ParentReading => {
        if (!hit || hit.id !== frame || signal.aborted || build.expiresAtMs <= Date.now()) return unknown;
        const result = parentReading(unknown, build, hit);
        lruSet(saved, key, result, MAX_SAMPLE_POINTS * 4);
        return result;
      };
      const request = { frames: [frame], layers: wanted, signal, priority: 'background' as const };
      return { reading: unknown, build, request, accept };
    }
    return { reading: unknown };
  };
}

export function parentReading(unknown: ParentReading, build: PinnedBuild, hit: FrameSample): ParentReading {
  const assessment = assessHour(hit, build);
  const support = build.manifest.descriptors.layers['wind-gust-10m']?.timeSupport;
  const gustType = support === 'interval-maximum' ? 'Max gust' : support === 'valid-time' ? 'Gust sample' : 'Gust';
  const exactForcing = unknown.forcing !== null && Date.parse(build.manifest.cycle) === Date.parse(unknown.forcing);
  return { ...unknown, cycle: build.manifest.cycle, exactForcing, assessment, gustType, state: checkedHour(assessment) };
}
