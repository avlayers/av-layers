import { boundsOverlap, boundsOverlapFraction, locateSampleCell, withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { DEFAULT_MODEL, MODEL_OPTIONS } from '@av/contracts/model-options';
import { computeFreshness, renderedFrames, type CatalogModelEntry } from '@av/contracts/publication';
import type { ApiClient } from './client-api.js';
import { lateRun, selectHostFrame, type FrameLike } from './client-time.js';
import type { GeoPoint, PinnedBuild } from './client-types.js';

export const AUTO_MODEL_ID = 'auto';
/** The unset preview camera is zoom 2. A longitude span of 180° is at least half the world. */
const GLOBE_MAX_ZOOM = 2;
const GLOBE_MIN_LONGITUDE_SPAN = 180;
/** Minimum viewport degree-area fraction for an off-center regional domain to qualify as covering the camera view. */
const VIEWPORT_MIN_OVERLAP_FRACTION = 0.15;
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

function heldCatalogEntry(build: PinnedBuild, catalogEntry: CatalogModelEntry | undefined, nowMs: number): CatalogModelEntry {
  const { manifest } = build;
  const published = MODEL_OPTIONS.find(option => option.modelId === manifest.model);
  const nominalDxMeters = catalogEntry?.nominalDxMeters ?? published?.nominalDxMeters;
  return {
    model: manifest.model,
    available: true,
    ...(nominalDxMeters !== undefined ? { nominalDxMeters } : {}),
    bounds: manifest.descriptors.bounds,
    latestBuildId: manifest.buildId,
    cycle: manifest.cycle,
    expiresAt: new Date(build.expiresAtMs).toISOString(),
    freshness: computeFreshness(manifest, nowMs),
  };
}

function isSeparateCatalogBuild(entry: CatalogModelEntry, held: PinnedBuild): boolean {
  if (entry.latestBuildId !== undefined) return entry.latestBuildId !== held.manifest.buildId;
  if (entry.cycle !== undefined) {
    const entryCycle = Date.parse(entry.cycle), heldCycle = Date.parse(held.manifest.cycle);
    return Number.isFinite(entryCycle) && Number.isFinite(heldCycle)
      ? entryCycle !== heldCycle
      : entry.cycle !== held.manifest.cycle;
  }
  return false;
}

function candidateInputs(models: readonly CatalogModelEntry[], held: PinnedBuild | null, nowMs: number): CandidateInput[] {
  if (!held) return models.map(model => ({ model }));
  const inputs: CandidateInput[] = [];
  let heldAdded = false;
  for (const entry of models) {
    if (entry.model === held.manifest.model) {
      if (entry.available && isSeparateCatalogBuild(entry, held)) inputs.push({ model: entry });
      if (!heldAdded) {
        inputs.push({ model: heldCatalogEntry(held, entry, nowMs), heldBuild: held });
        heldAdded = true;
      }
      continue;
    }
    inputs.push({ model: entry });
  }
  if (!heldAdded) inputs.push({ model: heldCatalogEntry(held, undefined, nowMs), heldBuild: held });
  return inputs;
}

function rankCatalogModels({ models, lat, lon, bounds: viewBounds = null, validTimeMs, nowMs = Date.now(), globe = false, clampTime = false, currentBuild = null }: CatalogSelection & { currentBuild?: PinnedBuild | null }): RankedCandidate[] {
  const point = finitePoint(lat, lon);
  const hasViewport = viewBounds !== null && viewBounds !== undefined;
  const heldActive = currentBuild && currentBuild.expiresAtMs > nowMs ? currentBuild : null;
  const candidates = candidateInputs(models, heldActive, nowMs).flatMap(({ model, heldBuild }): RankedCandidate[] => {
    if (!point && !hasViewport && model.model !== DEFAULT_MODEL) return [];
    const published = MODEL_OPTIONS.find(option => option.modelId === model.model);
    const bounds = model.bounds ?? published?.bounds, spacing = model.nominalDxMeters ?? published?.nominalDxMeters;
    const expiresAt = model.expiresAt ?? model.freshness?.expiresAt;
    if (!model.available || model.model === AUTO_MODEL_ID || !bounds || spacing === undefined || !(spacing > 0) ||
      !Number.isFinite(spacing) || (expiresAt !== undefined && !(Date.parse(expiresAt) > nowMs))) return [];
    const match = boundsMatch(model.model, bounds, point, viewBounds, globe);
    if (!match) return [];
    const earliest = model.freshness?.earliestValidTime, latest = model.freshness?.latestValidTime;
    const earliestMs = earliest !== undefined ? Date.parse(earliest) : Number.NaN;
    if (!clampTime && validTimeMs !== undefined && ((earliest !== undefined && !(validTimeMs >= earliestMs)) ||
      (latest !== undefined && !(validTimeMs <= Date.parse(latest))))) return [];
    if (validTimeMs === undefined && model.freshness?.horizonExhausted) return [];
    const tier = match[0] ? 0 : match[1] ? 1 : 2;
    const futureOnly = validTimeMs === undefined && Number.isFinite(earliestMs) && nowMs < earliestMs;
    const buildId = heldBuild?.manifest.buildId ?? model.latestBuildId ?? '';
    const key = heldBuild ? `held:${model.model}:${buildId}` : `catalog:${model.model}`;
    return [{ key, model, ...(heldBuild ? { heldBuild } : {}), spacing, cycle: Date.parse(model.cycle ?? '') || 0, buildId, tier, futureOnly, late: lateRun(model.model, model.cycle, nowMs) }];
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

/** @internal */
export function selectBestCatalogModel(options: CatalogSelection): string | null {
  return rankCatalogModels(options)[0]?.model.model ?? null;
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
  /** Whether this device draws Lift from map-data (default true); false ranks Lift from raster tiles alone. */
  mapDataLift?: boolean;
  currentBuild?: PinnedBuild | null;
  signal: AbortSignal;
}): Promise<AutoForecastSelection | null> {
  const { lat, lon, bounds: viewBounds = null, globe = false, validTimeMs, now: clock = Date.now, layers, field, mapDataLift = true, currentBuild = null, signal } = options;
  const point = finitePoint(lat, lon);
  // Lift ranks from raster tiles, or from map-data on a device that can draw it.
  const liftLayer = (build: PinnedBuild): LayerId | undefined =>
    layers.find(id => build.templates[id] || (mapDataLift && build.manifest.mapData && build.manifest.layers.includes(id)));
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
    let fallbackSelection: AutoForecastSelection | null = null;
    let fallbackTier = 0, fallbackLate = false, fallbackSpacing = 0;
    let held: AutoForecastSelection | null = null, heldTier = 0, heldLate = false, heldSpacing = 0;
    // Offline, a grid that lacks the Field ranks as if twice as coarse, the same rule as `held`. A held build (its probe
    // answered) still stands ahead of every fallback, one that keeps the Field included.
    const recordFallback = (build: PinnedBuild, frame: FrameLike, fbTier: number, fbLate: boolean, spacing: number): void => {
      if (field && !build.manifest.layers.includes(field)) spacing *= 2;
      if (!fallbackSelection || fbTier < fallbackTier || (fbTier === fallbackTier && (Number(fbLate) < Number(fallbackLate) || (fbLate === fallbackLate && spacing < fallbackSpacing)))) {
        fallbackSelection = { build, frame };
        fallbackTier = fbTier;
        fallbackLate = fbLate;
        fallbackSpacing = spacing;
      }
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
      if (held && (tier > heldTier || Number(late) > Number(heldLate) || spacing > 2 * heldSpacing)) break;
      if (tried.has(key)) continue;
      tried.add(key);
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
          const probe = async (id: LayerId) => (await api.sample(build, { lat: point.lat, lon: point.lon, layers: [id], frames: [frame.id], signal })).frames[0]?.layers[id]?.status;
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
          }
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
        if (!late && actualLate && candidates.slice(index + 1).some(candidate => (!onlyKeys || onlyKeys.has(candidate.key)) && !candidate.late && candidate.tier <= tier)) {
          recordFallback(build, frame, tier, actualLate, spacing);
          continue;
        }
        if (!field || probed === field) return { build, frame };
        // The grid lacks the chosen Field (or it has no answer here): it stands behind a later model of its tier that keeps
        // the Field on a grid at most twice as coarse.
        if (!held) { held = { build, frame }; heldTier = tier; heldLate = actualLate; heldSpacing = spacing; }
      } catch { signal.throwIfAborted(); }
    }
    signal.throwIfAborted();
    return held ?? fallbackSelection;
  };

  const primary = await runPass(false);
  if (primary) return primary;
  if (validTimeMs === undefined) {
    return deferredFutureOnly.size > 0 ? runPass(true, deferredFutureOnly) : null;
  }
  return hasViewport ? runPass(true) : null;
}
