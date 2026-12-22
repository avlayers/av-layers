import { boundsOverlap, boundsOverlapFraction, locateSampleCell, withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { DEFAULT_MODEL, MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type CatalogModelEntry } from '@av/contracts/publication';
import type { ApiClient } from './client-api.js';
import { lateRun, selectHostFrame, type FrameLike } from './client-time.js';
import type { GeoPoint, PinnedBuild } from './client-types.js';

export const AUTO_MODEL_ID = 'auto';
/** The unset preview camera is zoom 2. A longitude span of 180° is at least half the world. */
const GLOBE_MAX_ZOOM = 2;
const GLOBE_MIN_LONGITUDE_SPAN = 180;
/** Minimum viewport degree-area fraction for an off-center regional domain to qualify as covering the camera view. */
const VIEWPORT_MIN_OVERLAP_FRACTION = 0.15;
/** On first open a device build may have the map but lack the center sample. Field and Lift share this wait. */
const DEVICE_PROBE_MS = 1_000;
/** Probe answers for a grid that holds the center: Convergence reports a skipped cell as not-evaluated and the star rating a hazard. */
const USABLE = new Set(['valid', 'no-usable-lift', 'not-evaluated', 'hazard']);
export interface AutoForecastSelection { build: PinnedBuild; frame: FrameLike }
interface GlobeView { zoom?: number; west?: number; east?: number }

interface CatalogSelection {
  models: readonly CatalogModelEntry[];
  lat?: number;
  lon?: number;
  bounds?: GeographicBounds | null;
  validTimeMs?: number;
  nowMs?: number;
  globe?: boolean;
  clampTime?: boolean;
}

interface CandidateInput {
  readonly model: CatalogModelEntry;
  readonly heldBuild?: PinnedBuild;
}

interface RankedCandidate {
  readonly key: string;
  readonly model: CatalogModelEntry;
  readonly heldBuild?: PinnedBuild;
  readonly spacing: number;
  readonly cycle: number;
  readonly buildId: string;
  readonly tier: number;
  /** Earliest rendered frame is after `nowMs` when no `validTimeMs` was requested: ranks behind runs covering `nowMs`. */
  readonly futureOnly: boolean;
  /** Past its model's cycle age limit (`lateRun`): ranks behind fresh runs of its tier. */
  readonly late: boolean;
}

interface ProbedCandidate {
  readonly selection: AutoForecastSelection;
  readonly tier: number;
  readonly late: boolean;
  readonly spacing: number;
  readonly hasField: boolean;
  readonly cycle: number;
  readonly buildId: string;
  readonly model: string;
}

function isBetterProbed(a: ProbedCandidate, b: ProbedCandidate, globe: boolean, hasLocation: boolean, allowCoarseFallback: boolean): boolean {
  if (((globe && a.tier < 2 && b.tier < 2) || !hasLocation) && (a.model === DEFAULT_MODEL) !== (b.model === DEFAULT_MODEL)) {
    return a.model === DEFAULT_MODEL;
  }
  const cmp = a.tier - b.tier || Number(a.late) - Number(b.late)
    || (a.hasField !== b.hasField ? (a.hasField ? (allowCoarseFallback || a.spacing <= 2 * b.spacing ? -1 : 1) : (!allowCoarseFallback && b.spacing > 2 * a.spacing ? -1 : 1)) : 0)
    || a.spacing - b.spacing || b.cycle - a.cycle
    || (a.model < b.model ? -1 : Number(a.model > b.model))
    || (a.buildId === b.buildId ? 0 : b.buildId > a.buildId ? 1 : -1);
  return cmp < 0;
}

function finitePoint(lat: number | undefined, lon: number | undefined): GeoPoint | null {
  if (lat === undefined || lon === undefined || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

/** Whole-world cameras report a raw longitude span of at least 360°. A negative span crosses the dateline. */
function longitudeSpan(west: number, east: number): number {
  const span = east - west;
  if (span >= 360) return 360;
  return span < 0 ? span + 360 : span;
}

export function isGlobeView(view?: GlobeView | null): boolean {
  if (!view) return false;
  if (view.zoom !== undefined && Number.isFinite(view.zoom) && view.zoom <= GLOBE_MAX_ZOOM) return true;
  const { west, east } = view;
  if (west === undefined || east === undefined || !Number.isFinite(west) || !Number.isFinite(east)) return false;
  return longitudeSpan(west, east) >= GLOBE_MIN_LONGITUDE_SPAN;
}

/**
 * How a grid's bounds meet the camera: it holds the center, covers enough of the view, or is the global default that
 * overlaps the view (or, on a globe, holds the center or has none). `null` when it meets none of them.
 */
function boundsMatch(model: string, bounds: GeographicBounds, point: GeoPoint | null, view: GeographicBounds | null | undefined, globe: boolean): [center: boolean, viewport: boolean, fallback: boolean] | null {
  const center = point !== null && withinGeographicBounds(point.lat, point.lon, bounds);
  const viewport = !!view && boundsOverlapFraction(view, bounds) >= VIEWPORT_MIN_OVERLAP_FRACTION;
  const fallback = model === DEFAULT_MODEL && ((!!view && boundsOverlap(view, bounds)) || (globe && (point === null || center)));
  return center || viewport || fallback || (point === null && !view) ? [center, viewport, fallback] : null;
}

function isSeparateCatalogBuild(entry: CatalogModelEntry, held: PinnedBuild): boolean {
  if (entry.latestBuildId !== undefined) return entry.latestBuildId !== held.manifest.buildId;
  return entry.cycle !== undefined && entry.cycle !== held.manifest.cycle && Date.parse(entry.cycle) !== Date.parse(held.manifest.cycle);
}

/** Order eligible catalog entries for Auto and its full-horizon point fallback. */
export function rankCatalogModels({ models, lat, lon, bounds: viewBounds = null, validTimeMs, nowMs = Date.now(), globe = false, clampTime = false, currentBuild = null }: CatalogSelection & { currentBuild?: PinnedBuild | null }): RankedCandidate[] {
  const point = finitePoint(lat, lon);
  const hasViewport = viewBounds !== null && viewBounds !== undefined;
  const heldActive = currentBuild && currentBuild.expiresAtMs > nowMs ? currentBuild : null;
  const inputs: CandidateInput[] = [];
  let heldAdded = false;
  for (const entry of models) {
    if (heldActive && entry.model === heldActive.manifest.model) {
      if (entry.available && isSeparateCatalogBuild(entry, heldActive)) inputs.push({ model: entry });
      if (!heldAdded) { inputs.push({ model: entry, heldBuild: heldActive }); heldAdded = true; }
      continue;
    }
    inputs.push({ model: entry });
  }
  if (heldActive && !heldAdded) inputs.push({ model: { model: heldActive.manifest.model, available: true }, heldBuild: heldActive });
  const candidates = inputs.flatMap(({ model, heldBuild }): RankedCandidate[] => {
    const id = model.model;
    if (!point && !hasViewport && id !== DEFAULT_MODEL) return [];
    const published = MODEL_OPTIONS.find(option => option.modelId === id);
    const bounds = heldBuild ? heldBuild.manifest.descriptors.bounds : (model.bounds ?? published?.bounds);
    const spacing = model.nominalDxMeters ?? published?.nominalDxMeters;
    const expiresAt = model.expiresAt ?? model.freshness?.expiresAt;
    if ((!heldBuild && !model.available) || id === AUTO_MODEL_ID || !bounds || spacing === undefined || !(spacing > 0) ||
      !Number.isFinite(spacing) || (!heldBuild && expiresAt !== undefined && !(Date.parse(expiresAt) > nowMs))) return [];
    const match = boundsMatch(id, bounds, point, viewBounds, globe);
    if (!match) return [];
    const cycleStr = heldBuild ? heldBuild.manifest.cycle : model.cycle;
    let earliestMs: number, latestMs: number, exhausted: boolean;
    if (heldBuild) {
      const times = renderedFrames(heldBuild.manifest).map(frame => Date.parse(frame.validTime)).filter(Number.isFinite);
      const fallbackMs = Date.parse(cycleStr ?? '');
      earliestMs = times.length ? Math.min(...times) : fallbackMs;
      latestMs = times.length ? Math.max(...times) : fallbackMs;
      exhausted = latestMs <= nowMs;
    } else {
      earliestMs = model.freshness?.earliestValidTime !== undefined ? Date.parse(model.freshness.earliestValidTime) : Number.NaN;
      latestMs = model.freshness?.latestValidTime !== undefined ? Date.parse(model.freshness.latestValidTime) : Number.NaN;
      exhausted = Boolean(model.freshness?.horizonExhausted);
    }
    if (!clampTime && validTimeMs !== undefined && ((Number.isFinite(earliestMs) && !(validTimeMs >= earliestMs)) ||
      (Number.isFinite(latestMs) && !(validTimeMs <= latestMs)))) return [];
    if (validTimeMs === undefined && exhausted) return [];
    const tier = match[0] ? 0 : match[1] ? 1 : 2;
    const futureOnly = validTimeMs === undefined && Number.isFinite(earliestMs) && nowMs < earliestMs;
    const buildId = heldBuild?.manifest.buildId ?? model.latestBuildId ?? '';
    const key = heldBuild ? `h:${id}:${buildId}` : `c:${id}`;
    return [{ key, model, ...(heldBuild ? { heldBuild } : {}), spacing, cycle: Date.parse(cycleStr ?? '') || 0, buildId, tier, futureOnly, late: lateRun(id, cycleStr, nowMs) }];
  });
  candidates.sort((a, b) => {
    const preferGfs = ((globe && a.tier < 2 && b.tier < 2) || (point === null && !hasViewport)) && (a.model.model === DEFAULT_MODEL) !== (b.model.model === DEFAULT_MODEL);
    if (preferGfs) return a.model.model === DEFAULT_MODEL ? -1 : 1;
    return a.tier - b.tier || Number(a.futureOnly) - Number(b.futureOnly) || Number(a.late) - Number(b.late)
      || a.spacing - b.spacing || b.cycle - a.cycle
      || (a.model.model < b.model.model ? -1 : Number(a.model.model > b.model.model))
      || (a.buildId === b.buildId ? 0 : b.buildId > a.buildId ? 1 : -1)
      || Number(Boolean(b.heldBuild)) - Number(Boolean(a.heldBuild));
  });
  return candidates;
}

/** Match a rendered frame inside the run. An interior gap keeps the latest valid time at or before the clock. */
export function selectAutoFrame<T extends FrameLike>(frames: readonly T[], validTimeMs: number): T | null {
  const valid = frames.map(frame => Date.parse(frame.validTime));
  const earliest = Math.min(...valid), latest = Math.max(...valid);
  if (!valid.length || !(validTimeMs >= earliest && validTimeMs <= latest)) return null;
  const exact = frames.find((_, index) => valid[index] === validTimeMs);
  if (exact) return exact;
  const covering = frames.find(frame => Date.parse(frame.intervalStart) <= validTimeMs && validTimeMs <= Date.parse(frame.intervalEnd));
  if (covering) return covering;
  let chosen: T | null = null;
  for (let index = 0; index < frames.length; index += 1) {
    if (valid[index]! <= validTimeMs && (chosen === null || valid[index]! >= Date.parse(chosen.validTime))) chosen = frames[index]!;
  }
  return chosen;
}

export async function resolveAutoBuild(api: Pick<ApiClient, 'catalog' | 'latest' | 'sample'>, options: {
  lat?: number;
  lon?: number;
  bounds?: GeographicBounds | null;
  globe?: boolean;
  validTimeMs?: number;
  now?: () => number;
  layers: readonly LayerId[];
  /**
   * The chosen Field. A build whose manifest lists it outranks a finer build of the same tier that does not, when its
   * spacing is at most twice the finer one's; a coarser grid (GFS behind HRDPS) leaves the finer build, and Lift draws.
   */
  field?: LayerId | null;
  /** Whether this device draws Lift from map-data (default true). */
  mapDataLift?: boolean;
  /** On map startup, bound the wait for a center sample missing from a downloaded area. */
  mapStartup?: boolean;
  currentBuild?: PinnedBuild | null;
  signal: AbortSignal;
}): Promise<AutoForecastSelection | null> {
  const { lat, lon, bounds: viewBounds = null, globe = false, validTimeMs, now: clock = Date.now, layers, field, mapDataLift = true, currentBuild = null, signal } = options;
  /** Visibility is published only on GFS, RRFS, and WRF, so Auto falls back past regional models that lack it. */
  const allowCoarseFallback = field === 'visibility';
  const point = finitePoint(lat, lon);
  const liftLayer = (build: PinnedBuild): LayerId | undefined =>
    layers.find(id => mapDataLift && build.manifest.mapData && build.manifest.layers.includes(id));
  const hasViewport = viewBounds !== null && viewBounds !== undefined;
  let models: CatalogModelEntry[];
  try { models = await api.catalog({ signal }); }
  catch {
    signal.throwIfAborted();
    models = MODEL_OPTIONS.map(({ modelId }) => ({ model: modelId, available: true }));
  }
  const fetchedBuilds = new Map<string, PinnedBuild>();
  const deferredFutureOnly = new Set<string>();

  const runPass = async (clampTime: boolean, onlyKeys?: ReadonlySet<string>): Promise<AutoForecastSelection | null> => {
    const candidates = rankCatalogModels({ models, lat, lon, bounds: viewBounds, validTimeMs, nowMs: clock(), globe, clampTime, currentBuild });
    const tried = new Set<string>();
    const fallbacks: { selection: AutoForecastSelection; tier: number; late: boolean; missingField: boolean; spacing: number }[] = [];
    const confirmed: ProbedCandidate[] = [];
    const hasLocation = point !== null || hasViewport;
    const prefer = (best: ProbedCandidate | null, candidate: ProbedCandidate) =>
      !best || isBetterProbed(candidate, best, globe, hasLocation, allowCoarseFallback) ? candidate : best;
    let best: ProbedCandidate | null = null;
    function refreshBest(now: number): void {
      if (best && best.selection.build.expiresAtMs <= now) {
        best = confirmed.filter(item => item.selection.build.expiresAtMs > now).reduce<ProbedCandidate | null>(prefer, null);
      }
    }
    // Offline, a grid that lacks the Field ranks as if twice as coarse, the same rule as `best` (or behind any build
    // that publishes it when `allowCoarseFallback` is set). Any probed-valid build still stands ahead of every fallback.
    const recordFallback = (build: PinnedBuild, frame: FrameLike, tier: number, late: boolean, spacing: number): void => {
      const missingField = Boolean(field && !build.manifest.layers.includes(field));
      if (missingField && !allowCoarseFallback) spacing *= 2;
      fallbacks.push({ selection: { build, frame }, tier, late, missingField, spacing });
    };
    for (let index = 0; index < candidates.length; index += 1) {
      const { key, model: entry, heldBuild, spacing, tier, futureOnly, late } = candidates[index]!;
      const model = entry.model;
      signal.throwIfAborted();
      if (onlyKeys && !onlyKeys.has(key)) continue;
      if (!clampTime && futureOnly && !(globe && model === DEFAULT_MODEL)) {
        deferredFutureOnly.add(key);
        continue;
      }
      refreshBest(clock());
      if (best) {
        if (globe && best.model === DEFAULT_MODEL && best.tier < 2 && best.hasField && model !== DEFAULT_MODEL) break;
        if (!best.late) {
          if (tier > best.tier || late || ((!allowCoarseFallback || best.hasField) && spacing > 2 * best.spacing)) break;
        } else if (late && (tier > best.tier || ((!allowCoarseFallback || best.hasField) && spacing > (best.hasField ? best.spacing : 2 * best.spacing)))) {
          break;
        }
      }
      if (tried.has(key)) continue;
      tried.add(key);
      // Skip fetching `/latest` for an intermediate candidate whose catalog surfaces already show it lacks `field` and cannot beat `best`.
      if (allowCoarseFallback && best && !heldBuild && entry.surfaces && !entry.surfaces.some(s => s.layers.includes(field!))
        && !isBetterProbed({ selection: best.selection, tier, late, spacing, hasField: false, cycle: candidates[index]!.cycle, buildId: candidates[index]!.buildId, model }, best, globe, hasLocation, allowCoarseFallback)) {
        continue;
      }
      try {
        let build = heldBuild ?? fetchedBuilds.get(model);
        if (!build || build.expiresAtMs <= clock()) {
          if (heldBuild) continue;
          build = await api.latest(model, { signal });
          fetchedBuilds.set(model, build);
        }
        const now = clock();
        if (build.expiresAtMs <= now) continue;
        // A catalog candidate whose /latest pointer still serves the held build yields to the held candidate at its own rank.
        if (!heldBuild && currentBuild && currentBuild.expiresAtMs > now && model === currentBuild.manifest.model && build.manifest.buildId === currentBuild.manifest.buildId) continue;
        const actualLate = lateRun(model, build.manifest.cycle, now);
        const match = boundsMatch(model, build.manifest.descriptors.bounds, point, viewBounds, globe);
        if (!match) continue;
        const [centerMatch, viewportMatch, fallbackMatch] = match;
        const layer = field && build.manifest.layers.includes(field) ? field : liftLayer(build);
        const frames = renderedFrames(build.manifest);
        if (validTimeMs === undefined && frames.every(frame => Date.parse(frame.validTime) < now)) continue;
        if (!clampTime && validTimeMs === undefined && !(globe && model === DEFAULT_MODEL) && frames.every(frame => Date.parse(frame.validTime) > now)) {
          deferredFutureOnly.add(key);
          continue;
        }
        const frame = validTimeMs === undefined
          ? selectHostFrame(frames, now)
          : (selectAutoFrame(frames, validTimeMs) ?? (clampTime ? selectHostFrame(frames, validTimeMs) : null));
        if (!layer || !frame) continue;
        // Skip probing intermediate candidates that also lack the Field and cannot outrank `best`.
        const hasFieldInManifest = !field || build.manifest.layers.includes(field);
        refreshBest(clock());
        if (allowCoarseFallback && best && !hasFieldInManifest && !isBetterProbed({
          selection: { build, frame }, tier, late: actualLate, spacing, hasField: false,
          cycle: Date.parse(build.manifest.cycle) || 0, buildId: build.manifest.buildId, model,
        }, best, globe, hasLocation, allowCoarseFallback)) continue;
        let probed = layer;
        if (point !== null && !(globe && model === DEFAULT_MODEL && (centerMatch || viewportMatch || !hasViewport))) {
          const surface = build.manifest.surfaces.find(item => item.layers.includes(layer));
          const cell = surface && centerMatch ? locateSampleCell(surface.grid, point.lat, point.lon) : null;
          if (!centerMatch || !surface || cell === null) {
            if (hasViewport && (viewportMatch || fallbackMatch)) {
              recordFallback(build, frame, viewportMatch ? 1 : 2, actualLate, spacing);
            }
            continue;
          }
          const deadline = options.mapStartup && build.fromDevice && !currentBuild ? new AbortController() : undefined;
          const timer = deadline ? setTimeout(() => deadline.abort(), DEVICE_PROBE_MS) : undefined;
          const probeSignal = deadline ? AbortSignal.any([signal, deadline.signal]) : signal;
          const probe = async (id: LayerId) => (await api.sample(build, { lat: point.lat, lon: point.lon, layers: [id], frames: [frame.id], signal: probeSignal })).frames[0]?.layers[id]?.status;
          let status: string | undefined;
          try {
            status = await probe(layer);
            // The Field has no answer here (an interval-mean at an edge frame): the grid stands on Lift, like one that lacks the Field.
            const lift = liftLayer(build);
            if (layer === field && !USABLE.has(status!) && lift) status = await probe(probed = lift);
          } catch {
            signal.throwIfAborted();
            // The probe could not be read (offline, with the run held on the device): the grid reaches the center, so it stands behind any model whose probe answers.
            if (build.expiresAtMs > clock()) recordFallback(build, frame, 0, actualLate, spacing);
            continue;
          } finally { clearTimeout(timer); }
          signal.throwIfAborted();
          if (build.expiresAtMs <= clock()) continue;
          if (!USABLE.has(status!)) {
            // A regional grid that holds the center outranks grids that only overlap the view; the global default never does.
            if (status === 'outside-domain' && hasViewport && (viewportMatch || fallbackMatch)) {
              recordFallback(build, frame, model === DEFAULT_MODEL ? (viewportMatch ? 1 : 2) : 0, actualLate, spacing);
            }
            continue;
          }
        }
        const probedCandidate: ProbedCandidate = {
          selection: { build, frame },
          tier,
          late: actualLate,
          spacing,
          hasField: !field || probed === field,
          cycle: Date.parse(build.manifest.cycle) || 0,
          buildId: build.manifest.buildId,
          model,
        };
        refreshBest(clock());
        confirmed.push(probedCandidate);
        best = prefer(best, probedCandidate);
        if (!best.late && best.hasField) return best.selection;
      } catch { signal.throwIfAborted(); }
    }
    signal.throwIfAborted();
    // A run can expire while a later candidate is being probed.
    const now = clock();
    refreshBest(now);
    if (best) return best.selection;
    return fallbacks.sort((a, b) => a.tier - b.tier || Number(a.late) - Number(b.late) || (allowCoarseFallback ? Number(a.missingField) - Number(b.missingField) : 0) || a.spacing - b.spacing)
      .find(item => item.selection.build.expiresAtMs > now)?.selection ?? null;
  };

  const primary = await runPass(false);
  if (primary) return primary;
  if (validTimeMs === undefined) {
    return deferredFutureOnly.size > 0 ? runPass(true, deferredFutureOnly) : null;
  }
  return hasViewport ? runPass(true) : null;
}
