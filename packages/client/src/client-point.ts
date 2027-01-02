/** Load a point's selected sample first, with bounded pages for the remaining forecast. */
import { HOUR_MS } from '@av/contracts/time';
import { CONVERGENCE_LAYER_IDS, STAR_RATING_LAYER_IDS, type LayerId } from '@av/contracts/layers';
import { maxProfileFrames } from '@av/contracts/point-products';
import type { ClientManifestV5 } from '@av/contracts/manifest-client';
import { renderedFrames, surfaceFrameCount } from '@av/contracts/publication';
import type { PinnedBuild, PointFrame, PointHorizon, PointSeries, PointSeriesLoader, PointTerrain } from './client-types.ts';

const MAX_PAGES = 16;
const MAX_PROFILE_GROUPS_PER_PAGE = 6;
const PROFILE_PROGRESS_COALESCE_MS = 50;
const VISIBLE_DAY_HALF_WINDOW_MS = 12 * HOUR_MS;
const liftLayers = ['usable-lift-msl', 'usable-lift-agl'] as const;
const headlineLiftLayers = ['thermal-velocity', 'surface-lcl-msl'] as const;
const surfaceWindLayers = ['wind-10m-u', 'wind-10m-v', 'wind-gust-10m'] as const;
/** Native layers replaced by the samples at the exact place when a frame also has map lift. */
export const POINT_NATIVE_SAMPLES = [...surfaceWindLayers, ...headlineLiftLayers] as const;
const diagnostics = ['precip-rate', 'thermal-velocity', 'thermal-top-msl', 'surface-lcl-msl',
  'bl-mean-wind-u', 'bl-mean-wind-v', 'wind-10m-u', 'wind-10m-v'] as const;
const scalarFields: readonly LayerId[] = [...liftLayers, ...diagnostics, 'cloud-cover-total'];

/** Page a frame axis so each request stays inside the point value budget. */
export function fieldSeriesPages(frameIds: readonly string[], fieldCount: number, maxSampleValues: number): string[][] {
  if (!Number.isSafeInteger(fieldCount) || fieldCount < 1) throw new RangeError('Field series requires a field');
  if (!Number.isSafeInteger(maxSampleValues) || maxSampleValues < 1) throw new RangeError('Field series exceeds the sample budget');
  const pageSize = Math.floor(maxSampleValues / fieldCount);
  if (pageSize < 1) throw new RangeError('Field series exceeds the sample budget');
  const pages: string[][] = [];
  for (let offset = 0; offset < frameIds.length; offset += pageSize) pages.push(frameIds.slice(offset, offset + pageSize));
  return pages;
}
// Chart scalars and the inputs to /profile cloud and wind diagnostics; `bl-w` is the sum of two convergence layers already here.
const profileFields: readonly LayerId[] = [...diagnostics, ...CONVERGENCE_LAYER_IDS.filter(layer => layer !== 'bl-w'), 'pbl-height-agl', 'wind-gust-10m',
  'sfc-temp-c', 'sfc-dewpoint-c', 'cape-jkg', 'cloud-cover-total', 'cloud-cover-low', ...STAR_RATING_LAYER_IDS, 'storm-level', 'cloud-cover-mid', 'cloud-cover-high'];

/** Published map-lift layers and the frames where those layers can be sampled. */
export function pointLiftExpectation(build: Pick<PinnedBuild, 'manifest'>): { layers: readonly LayerId[]; frames: ReadonlySet<string> } {
  const { manifest } = build;
  const fine = manifest.surfaces.find(surface => surface.kind === 'fine');
  if (!fine) return { layers: [], frames: new Set() };
  const layers = liftLayers.filter(layer => fine.layers.includes(layer));
  return { layers, frames: new Set(manifest.frames.slice(0, surfaceFrameCount(manifest, fine)).map(frame => frame.id)) };
}

function nativeSurface({ manifest }: Pick<PinnedBuild, 'manifest'>) {
  return manifest.surfaces.find(surface => surface.kind === 'native');
}

function profileSeriesPages(
  manifest: ClientManifestV5,
  surface: NonNullable<ReturnType<typeof nativeSurface>>,
  frameIds: readonly string[],
  pageSize: number,
  maxPages: number,
): string[][] {
  if (!frameIds.length) return [];
  const profileGroups = surface.profiles?.groups ?? [];
  if (profileGroups.length <= MAX_PROFILE_GROUPS_PER_PAGE) return fieldSeriesPages(frameIds, 1, pageSize);
  const indexById = new Map(manifest.frames.map((frame, index) => [frame.id, index]));
  const buckets = new Map<number, string[][]>();
  let covered = 0;
  for (const group of profileGroups) {
    const selected = frameIds.filter(id => {
      const index = indexById.get(id);
      return index !== undefined && index >= group.firstFrame && index < group.firstFrame + group.frameCount;
    });
    if (!selected.length) continue;
    covered += selected.length;
    const inRange = (s: { firstFrame: number; frameCount: number }) => group.firstFrame >= s.firstFrame && group.firstFrame < s.firstFrame + s.frameCount;
    const scalarGroup = 'groups' in surface.samples
      ? Math.max(0, surface.samples.groups.findIndex(inRange))
      : surface.samples.shards.find(inRange)?.group ?? 0;
    const bucket = buckets.get(scalarGroup) ?? [];
    bucket.push(...fieldSeriesPages(selected, 1, pageSize));
    buckets.set(scalarGroup, bucket);
  }
  if (covered !== frameIds.length) return fieldSeriesPages(frameIds, 1, pageSize);
  const pages: string[][] = [];
  for (const bucket of buckets.values()) {
    const pageCount = Math.ceil(bucket.length / MAX_PROFILE_GROUPS_PER_PAGE);
    for (let i = 0; i < pageCount; i++) {
      const merged = bucket.slice(Math.floor(i * bucket.length / pageCount), Math.floor((i + 1) * bucket.length / pageCount)).flat();
      pages.push(...fieldSeriesPages(merged, 1, pageSize));
    }
  }
  return pages.length <= maxPages ? pages : fieldSeriesPages(frameIds, 1, pageSize);
}

function prioritizeVisibleDayPages(
  manifest: ClientManifestV5,
  pages: string[][],
  selectedFrameId: string | undefined,
): string[][] {
  if (pages.length <= 1 || !selectedFrameId) return pages;
  const selectedFrame = manifest.frames.find(frame => frame.id === selectedFrameId);
  if (!selectedFrame) return pages;
  const selectedMs = Date.parse(selectedFrame.validTime);
  if (!Number.isFinite(selectedMs)) return pages;
  const timeById = new Map(manifest.frames.map(frame => [frame.id, Date.parse(frame.validTime)]));
  const visible: string[][] = [];
  const later: string[][] = [];
  for (const page of pages) {
    if (page.some(id => Math.abs((timeById.get(id) ?? Infinity) - selectedMs) <= VISIBLE_DAY_HALF_WINDOW_MS)) visible.push(page);
    else later.push(page);
  }
  return visible.length && later.length ? [...visible, ...later] : pages;
}

export function hasNativeProfiles(build: PinnedBuild): boolean {
  return nativeSurface(build)?.profiles !== undefined;
}

/** Which layers a point forecast takes from `/sample`, on which frames, and which from `/profile`; `/sample` wins where both have one. */
export function pointSelection(build: Pick<PinnedBuild, 'manifest'>, visibility = false) {
  const native = nativeSurface(build);
  if (!native?.profiles) {
    const { manifest } = build;
    const layers = scalarFields.filter(layer => manifest.layers.includes(layer));
    if (visibility && manifest.layers.includes('visibility')) layers.push('visibility');
    return { layers, sample: { layers, frames: undefined }, profile: null };
  }
  const lift = pointLiftExpectation(build);
  const max = build.manifest.descriptors.maxSampleValues;
  const sampledNative = POINT_NATIVE_SAMPLES.filter(layer => native.layers.includes(layer));
  const headlineLift = headlineLiftLayers.filter(layer => native.layers.includes(layer));
  const surfaceWind = surfaceWindLayers.filter(layer => native.layers.includes(layer));
  const extra = lift.layers.length + sampledNative.length <= max ? sampledNative
    : lift.layers.length + headlineLift.length <= max ? headlineLift
    : lift.layers.length + surfaceWind.length <= max ? surfaceWind
    : [];
  const sample = lift.layers.length > 0 && extra.length > 0
    ? { layers: [...lift.layers, ...extra], frames: lift.frames }
    : lift;
  const selected = native.layers.filter(layer => profileFields.includes(layer) || (visibility && layer === 'visibility'));
  // The profile route requires a scalar selection alongside the atmospheric levels.
  const layers = selected.length ? selected : native.layers.slice(0, 1);
  return { layers: [...lift.layers, ...layers], sample, profile: { layers, levelCount: native.profiles.levelCount } };
}

function pointFrames(manifest: ClientManifestV5, horizon: PointHorizon) {
  const frames = horizon === 'forecast' ? manifest.frames : renderedFrames(manifest);
  return frames.map(frame => frame.id);
}

export function pointSeriesSelection(build: PinnedBuild, horizon: PointHorizon = 'day', visibility = false) {
  const { layers } = pointSelection(build, visibility);
  return { layers, frames: layers.length ? pointFrames(build.manifest, horizon) : [] };
}

type ReadPage = (frames: readonly string[], layers: readonly LayerId[], signal: AbortSignal) => Promise<{ frames: readonly PointFrame[] }>;
interface PointSource {
  read: ReadPage;
  layers: readonly LayerId[];
  frames?: ReadonlySet<string>;
  ready: Set<string>;
  pageSize(): number;
}

export function createPointSeriesLoader(
  build: PinnedBuild,
  readSample: ReadPage,
  readProfile: ReadPage,
  assertLive: () => void,
  readTerrain?: (signal: AbortSignal) => Promise<PointTerrain | null>,
  visibility = false,
): PointSeriesLoader {
  const m = build.manifest, native = nativeSurface(build), cache = new Map<string, PointFrame>();
  const sampled = new Set<string>(), profiled = new Set<string>();
  let siteTerrain: PointTerrain | null | undefined;
  const { layers, sample, profile } = pointSelection(build, visibility);
  const sources: PointSource[] = [];
  if (sample.layers.length) sources.push({ read: readSample, layers: sample.layers, frames: sample.frames,
    ready: sampled, pageSize: () => Math.floor(m.descriptors.maxSampleValues / sample.layers.length) });
  if (profile) sources.push({ read: readProfile, layers: profile.layers, frames: undefined,
    ready: profiled, pageSize: () => maxProfileFrames(profile.levelCount, profile.layers.length) });
  let pending: Promise<unknown> = Promise.resolve(), active: AbortController | null = null, disposed = false;
  return {
    load(horizon, signal, options) {
      active?.abort();
      const controller = new AbortController(); active = controller;
      const live = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const previous = pending;
      const work = (async () => {
        await previous.catch(() => {});
        if (disposed) throw new Error('Point series is closed');
        const assertActive = () => { live.throwIfAborted(); assertLive(); };
        assertActive();
        if (!layers.length) throw new Error('Point fields are unavailable');
        const frames = pointFrames(m, horizon).filter(id => !options?.only || options.only.has(id));
        // With no frame left, a name that matches none.
        const first = frames.find(id => id === options?.frameId) ?? frames[0] ?? '';
        const plans = sources.map(source => {
          const missing = frames.filter(id => (!source.frames || source.frames.has(id)) && !source.ready.has(id));
          const requests: string[][] = [];
          const parallel = source.ready === profiled && (native?.profiles?.groups.length ?? 0) > MAX_PROFILE_GROUPS_PER_PAGE;
          const hasFirstPage = missing.includes(first);
          if (missing.length) {
            const pageSize = source.pageSize();
            if (pageSize < 1) throw new RangeError('Point response exceeds the byte budget');
            if (hasFirstPage) requests.push([first]);
            const rest = missing.filter(id => id !== first);
            const restPages = parallel && native
              ? prioritizeVisibleDayPages(m, profileSeriesPages(m, native, rest, pageSize, MAX_PAGES - requests.length), first)
              : fieldSeriesPages(rest, 1, pageSize);
            if (requests.length + restPages.length > MAX_PAGES) throw new RangeError('Point forecast page budget exceeded');
            requests.push(...restPages);
          }
          return { source, requests, parallel, hasFirstPage };
        });
        const view = (): PointSeries => ({
          layers,
          frames: frames.flatMap(id => cache.get(id) ?? []),
          ...(siteTerrain ? { siteTerrain } : {}),
        });
        let profileProgressDirty = false;
        let profileProgressTimer: ReturnType<typeof setTimeout> | undefined;
        let progressFailure: { cause: unknown } | undefined;
        const clearProfileProgressTimer = () => {
          if (profileProgressTimer !== undefined) {
            clearTimeout(profileProgressTimer);
            profileProgressTimer = undefined;
          }
        };
        const progress = (loading: boolean, result?: PointSeries) => {
          assertActive();
          profileProgressDirty = false;
          clearProfileProgressTimer();
          options?.onProgress?.(result ?? view(), frames.length, loading);
          assertActive();
        };
        const scheduleProfileProgress = () => {
          profileProgressDirty = true;
          if (!options?.onProgress || profileProgressTimer !== undefined || live.aborted || disposed) return;
          profileProgressTimer = setTimeout(() => {
            profileProgressTimer = undefined;
            if (!profileProgressDirty || outstanding <= 0 || selectedLiftPending || live.aborted || disposed) return;
            try {
              progress(true);
            } catch (cause) {
              if (!live.aborted && !disposed) {
                progressFailure ??= { cause };
                controller.abort(cause);
              }
            }
          }, PROFILE_PROGRESS_COALESCE_MS);
        };
        live.addEventListener('abort', clearProfileProgressTimer, { once: true });
        const needsTerrain = readTerrain !== undefined && siteTerrain === undefined;
        let outstanding = plans.reduce((count, plan) => count + plan.requests.length, 0) + (needsTerrain ? 1 : 0);
        // Fetch sources in parallel, giving the selected map sample the first view.
        let selectedLiftPending = sample.layers.length > 0 && sample.frames?.has(first) === true && !sampled.has(first);
        let failure: { cause: unknown } | undefined;
        let settled: PromiseSettledResult<void>[];
        try {
          if (outstanding && !selectedLiftPending && cache.has(first)) progress(true);
          const terrainTask = needsTerrain
            ? (async () => {
                try {
                  const resolved = await readTerrain(live);
                  assertActive();
                  // Keep transient unavailable tile outcomes retryable while latching authoritative null/valid/outside-domain.
                  siteTerrain = resolved?.status === 'unavailable' ? undefined : resolved;
                } catch {
                  assertActive();
                  // Transient failure: leave siteTerrain undefined so a subsequent load retries.
                }
                if (--outstanding > 0 && !selectedLiftPending && cache.size > 0) progress(true);
              })()
            : Promise.resolve();
          settled = await Promise.allSettled([
            terrainTask,
            ...plans.map(async ({ source, requests, parallel, hasFirstPage }) => {
              const applyPage = (response: { frames: readonly PointFrame[] }) => {
                for (const frame of response.frames) {
                  const previousFrame = cache.get(frame.id);
                  // Bilinear `/sample` surface layers stay authoritative over single-donor `/profile` scalars regardless of arrival order.
                  const mergedLayers = previousFrame
                    ? source.ready === sampled
                      ? { ...previousFrame.layers, ...frame.layers }
                      : { ...frame.layers, ...previousFrame.layers }
                    : frame.layers;
                  cache.set(frame.id, previousFrame
                    ? { ...previousFrame, ...frame, layers: mergedLayers }
                    : frame);
                  source.ready.add(frame.id);
                }
              };
              const restPages = hasFirstPage ? requests.slice(1) : requests;
              if (parallel && restPages.length > 1) {
                if (hasFirstPage) {
                  let firstResponse;
                  try { firstResponse = await source.read(requests[0]!, source.layers, live); }
                  catch (cause) {
                    assertActive();
                    failure ??= { cause };
                    outstanding -= requests.length;
                    return;
                  }
                  assertActive();
                  applyPage(firstResponse);
                  if (--outstanding > 0 && !selectedLiftPending) progress(true);
                }
                let restSettled: PromiseSettledResult<boolean>[];
                try {
                  restSettled = await Promise.allSettled(restPages.map(async ids => {
                    let response;
                    try { response = await source.read(ids, source.layers, live); }
                    catch (cause) {
                      assertActive();
                      failure ??= { cause };
                      --outstanding;
                      return false;
                    }
                    assertActive();
                    applyPage(response);
                    if (--outstanding > 0) scheduleProfileProgress();
                    return true;
                  }));
                } finally {
                  clearProfileProgressTimer();
                }
                for (const item of restSettled) if (item.status === 'rejected') throw item.reason;
                if (outstanding > 0 && !selectedLiftPending && profileProgressDirty) {
                  progress(true);
                }
                return;
              }
              for (const [index, ids] of requests.entries()) {
                const selectsLift = selectedLiftPending && source.ready === sampled;
                let response;
                try { response = await source.read(ids, source.layers, live); }
                catch (cause) {
                  assertActive();
                  failure ??= { cause };
                  outstanding -= requests.length - index;
                  if (selectsLift) {
                    selectedLiftPending = false;
                    if (outstanding && (cache.has(first) || profileProgressDirty)) progress(true);
                  }
                  return;
                }
                assertActive();
                applyPage(response);
                if (selectsLift) selectedLiftPending = false;
                if (--outstanding > 0 && !selectedLiftPending) progress(true);
              }
            }),
          ]);
        } finally {
          clearProfileProgressTimer();
          live.removeEventListener('abort', clearProfileProgressTimer);
        }
        if (progressFailure) throw progressFailure.cause;
        for (const result of settled) if (result.status === 'rejected') throw result.reason;
        assertActive();
        const result = view();
        if (!failure || result.frames.length) progress(false, result);
        if (failure) throw failure.cause;
        return result;
      })();
      pending = work;
      return work.finally(() => {
        controller.abort();
        if (active === controller) active = null;
      });
    },
    dispose() { disposed = true; active?.abort(); cache.clear(); sampled.clear(); profiled.clear(); siteTerrain = undefined; }
  };
}
