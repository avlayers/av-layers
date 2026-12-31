import { DAY_MS, MINUTE_MS } from '@av/contracts/time';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { ApiClient, ForecastCapacityError, normalizePoint, sampleFieldMosaic, type FieldMapSource, type PinnedBuild, type RequestPriority } from '@av/client';
import { isobarLattice, ISOBAR_SPACING_M } from '@av/client/contours';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import type { LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import { fieldView } from './cloud-cover';
import { alignedTo, lonWindow, type LonLatWindow } from './lon-window';
import { MAX_LAT, METRES_PER_DEGREE } from '../map/mercator';
import { lruSet } from '../../platform/lru';
import { offWifi } from '../../platform/connection';

export interface SynopticField {
  readonly id: string;
  readonly buildId: string;
  readonly frame: string;
  readonly cols: number;
  readonly rows: number;
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
  readonly total: Float32Array;
  readonly low: Float32Array;
  readonly mslp: Float32Array;
  readonly hasClouds: boolean;
  readonly hasMslp: boolean;
  readonly cloudsEvaluated?: boolean;
  readonly mslpEvaluated?: boolean;
}

export type ViewportBounds = LonLatWindow;

interface SynopticChannelNeed {
  readonly needClouds?: boolean;
  readonly needMslp?: boolean;
}

/** `/samples` points: one 48-point batch fits inside MAX_SAMPLE_POINTS=64 and packs 2–5 frames per HTTP request. Pressure alone comes from its map-data field where the build publishes one. */
const MIN_LATTICE = { cols: 8, rows: 6 } as const;
/** Most point spacings a wide view pads each edge by. */
const MARGIN_SPACINGS = 3;
/** Field cells across the pressure read, as before the denser points: they share one mosaic, so they add no requests. */
const PRESSURE_TEXELS = 64;

type SampleBox = ViewportBounds & { readonly key: string; readonly cols: number; readonly rows: number };
const MAX_FIELD_CACHE = 256;
const MAX_FOREGROUND_INFLIGHT = 3;
/** Warming requests in flight at once (each carries up to `batchSize` hours). A cold `/samples` read is R2-latency bound (about 1.7 s for 80 ranges), so they overlap. */
const WARM_CONCURRENCY = 3;

interface WarmPlan {
  readonly build: PinnedBuild;
  readonly raw: ViewportBounds;
  readonly box: SampleBox;
  readonly wantClouds: boolean;
  readonly wantMslp: boolean;
  readonly hasLow: boolean;
  readonly batchSize: number;
  readonly anchorFrame: string;
  readonly failed: Set<string>;
}

export function rawMapViewBounds(map: MapLibreMap): ViewportBounds {
  const b = map.getBounds();
  return lonWindow(b.getWest(), b.getSouth(), b.getEast(), b.getNorth());
}

/** Metres per degree of longitude on the row of `box` nearest the equator, where a degree is longest. */
const widestLonMetres = (box: ViewportBounds): number =>
  METRES_PER_DEGREE * Math.cos((box.south <= 0 && box.north >= 0 ? 0 : Math.min(Math.abs(box.south), Math.abs(box.north))) * Math.PI / 180);

/** Pressure lattice of `box`: its width measured on the row nearest the equator, so no row is sparser. */
function latticeOf(box: ViewportBounds): { cols: number; rows: number; spaced: boolean } {
  return isobarLattice((box.east - box.west) * widestLonMetres(box), (box.north - box.south) * METRES_PER_DEGREE, MIN_LATTICE);
}

const sampleBox = (box: ViewportBounds & { readonly key: string }, { cols, rows }: { cols: number; rows: number }): SampleBox =>
  ({ ...box, key: `${box.key}:${cols}x${rows}`, cols, rows });

/** `raw` grown by the pads and moved outward onto a power-of-two degree lattice from 1/128° to `2 ** maxExponent`. */
function snappedBox(raw: ViewportBounds, padLon: number, padLat: number, maxExponent: number): ViewportBounds & { readonly key: string } {
  const spanLon = Math.max(0.04, raw.east - raw.west), spanLat = Math.max(0.03, raw.north - raw.south);
  const box = lonWindow(raw.west - padLon, raw.south - padLat, raw.east + padLon, raw.north + padLat);
  // Every step divides 360, so a view a whole turn away lands on the same lattice.
  const step = 2 ** Math.max(-7, Math.min(maxExponent, Math.floor(Math.log2(Math.min(spanLon, spanLat) * 0.12))));
  let west = Math.floor(box.west / step) * step, east = Math.ceil(box.east / step) * step;
  if (east - west > 360) { west = -180; east = 180; }
  // Unequal outward moves can carry the centre past ±180, which a MapLibre image source rejects; a whole turn keeps the lattice.
  const turn = (west + east) / 2 >= 180 ? -360 : (west + east) / 2 < -180 ? 360 : 0;
  west += turn; east += turn;
  const south = Math.max(-MAX_LAT, Math.floor(box.south / step) * step), north = Math.min(MAX_LAT, Math.ceil(box.north / step) * step);
  return { west, south, east, north, key: `${west},${south},${east},${north}` };
}

/**
 * Padded sample box (`38%` per edge, at most 20° by 14°) with its edges moved outward onto a power-of-two degree lattice,
 * and its sample lattice. Views that share a key therefore share the box and its sample points, so a cached field always
 * covers the view that finds it by key and repeated requests are identical. Points read with `/samples` stay 8 x 6, in
 * one request. Pressure read from its map-data field (`dense`) costs nothing per point, so it takes `isobarLattice`'s
 * points instead, and a view wider than 64 of them (a country or continent) pads one to `MARGIN_SPACINGS` point spacings,
 * on a lattice up to 2°, so its points stay at most `ISOBAR_SPACING_M` apart while pans keep the field.
 */
export function scaleAdaptiveSampleBox(raw: ViewportBounds, dense: boolean): SampleBox {
  const spanLon = Math.max(0.04, raw.east - raw.west), spanLat = Math.max(0.03, raw.north - raw.south);
  const padLon = Math.min(20, spanLon * 0.38), padLat = Math.min(14, spanLat * 0.38);
  const padded = snappedBox(raw, padLon, padLat, -1), lattice = dense ? latticeOf(padded) : MIN_LATTICE;
  if (lattice.cols * lattice.rows <= MAX_SAMPLE_POINTS) return sampleBox(padded, lattice);
  const marginLat = ISOBAR_SPACING_M / METRES_PER_DEGREE, marginLon = ISOBAR_SPACING_M / Math.max(0.1 * METRES_PER_DEGREE, widestLonMetres(raw));
  // As many spacings, up to MARGIN_SPACINGS, as keep the points that far apart, or one with the points spread evenly.
  for (let spacings = MARGIN_SPACINGS; ; spacings--) {
    const margined = snappedBox(raw, Math.min(padLon, spacings * marginLon), Math.min(padLat, spacings * marginLat), 1), lattice = latticeOf(margined);
    if (lattice.spaced || spacings === 1) return sampleBox(margined, lattice);
  }
}

export function synopticFieldCoversView(field: ViewportBounds, view: ViewportBounds): boolean {
  const raw = alignedTo(view, field);
  if (field.west > raw.west || field.east < raw.east || field.south > raw.south || field.north < raw.north) {
    return false;
  }
  const viewSpanLon = Math.max(0.04, raw.east - raw.west);
  const fieldSpanLon = field.east - field.west;
  return fieldSpanLon <= viewSpanLon * 2.85;
}

/**
 * Orders forecast frames for pilot scrubbing:
 * 1. Immediate same-day scrub window (`+1, -1, +2, +3, -2, +4..+8`),
 * 2. Multi-day same-hour jump targets (`anchor` UTC hour on subsequent/prior days),
 * 3. Remaining horizon frames outward from `anchorFrame`.
 * `bounded` (off Wi-Fi) stops after the window and the next day's same hour.
 */
export function pilotHorizonFrameOrder(build: PinnedBuild, anchorFrame: string, bounded = offWifi()): string[] {
  const frames = renderedFrames(build.manifest);
  const anchorIdx = frames.findIndex(f => f.id === anchorFrame);
  if (anchorIdx < 0) return frames.map(f => f.id);

  const ordered: string[] = [];
  const seen = new Set<string>([anchorFrame]);
  const push = (idx: number) => {
    const f = frames[idx];
    if (f && !seen.has(f.id)) {
      seen.add(f.id);
      ordered.push(f.id);
    }
  };

  for (const offset of [1, -1, 2, 3, -2, 4, 5, 6, 7, 8]) push(anchorIdx + offset);

  const anchorMs = Date.parse(frames[anchorIdx]!.validTime);
  if (bounded) {
    const tomorrow = frames.findIndex(f => Date.parse(f.validTime) >= anchorMs + DAY_MS);
    if (tomorrow >= 0) push(tomorrow);
    return ordered;
  }
  if (Number.isFinite(anchorMs)) {
    const anchorTodMs = ((anchorMs % DAY_MS) + DAY_MS) % DAY_MS;
    const sameHourIndices: Array<{ idx: number; dayDist: number }> = [];
    for (let i = 0; i < frames.length; i++) {
      if (seen.has(frames[i]!.id)) continue;
      const ms = Date.parse(frames[i]!.validTime);
      if (!Number.isFinite(ms)) continue;
      const tod = ((ms % DAY_MS) + DAY_MS) % DAY_MS;
      const diff = Math.min(Math.abs(tod - anchorTodMs), DAY_MS - Math.abs(tod - anchorTodMs));
      if (diff <= 90 * MINUTE_MS) {
        sameHourIndices.push({ idx: i, dayDist: Math.abs(ms - anchorMs) });
      }
    }
    sameHourIndices.sort((a, b) => a.dayDist - b.dayDist);
    for (const item of sameHourIndices) push(item.idx);
  }

  const maxWarm = 31;
  for (let radius = 1; radius < frames.length && ordered.length < maxWarm; radius++) {
    push(anchorIdx + radius);
    if (ordered.length >= maxWarm) break;
    push(anchorIdx - radius);
  }
  return ordered.slice(0, maxWarm);
}

/** Fraction 0..1 from a cloud cover percentage, clamped. */
export function cloudFraction(percent: number): number {
  return Math.max(0, Math.min(100, percent)) * 0.01;
}

function cellValue(cell: { readonly status: string; readonly value: number | null } | undefined): number | null {
  if (!cell || cell.status === 'unavailable' || cell.status === 'outside-domain') return null;
  return typeof cell.value === 'number' && Number.isFinite(cell.value) ? cell.value : null;
}

function fieldSatisfies(field: SynopticField, wantClouds: boolean, wantMslp: boolean): boolean {
  return (!wantClouds || field.hasClouds || Boolean(field.cloudsEvaluated)) &&
    (!wantMslp || field.hasMslp || Boolean(field.mslpEvaluated));
}

/** The `cols` x `rows` points spread over `box`, row by row from the north-west corner. */
function latticePoints(box: ViewportBounds, { cols, rows }: { readonly cols: number; readonly rows: number }): { lat: number; lon: number }[] {
  return Array.from({ length: cols * rows }, (_, n) => {
    const lat = box.north - (Math.floor(n / cols) / (rows - 1)) * (box.north - box.south), lon = box.west + ((n % cols) / (cols - 1)) * (box.east - box.west);
    // Four decimals (about 11 m) keep the query short and identical between requests.
    return normalizePoint(Math.round(lat * 1e4) / 1e4, Math.round(lon * 1e4) / 1e4);
  });
}

/**
 * Fetches, caches, and background-warms viewport-adaptive synoptic fields (`cloud-cover-total`,
 * `cloud-cover-low`, `mslp-hpa`) using multi-frame `api.samples` batches.
 */
export class SynopticSampler {
  private readonly cache = new Map<string, SynopticField>();
  private readonly fgInflight = new Map<string, { promise: Promise<SynopticField | null>; controller: AbortController }>();
  private readonly warmInflight = new Map<AbortController, readonly string[]>();
  private warmPlan: WarmPlan | null = null;
  private preferred: readonly string[] = [];
  private active: SynopticField | null = null;
  /** Builds whose pressure field has been read (true) or found missing (false); the dense lattice waits for true. */
  private readonly pressureFields = new Map<string, boolean>();
  private readonly pressureProbes = new Map<string, Promise<void>>();

  /** `fields` reads pressure from its map-data field where the build publishes one; `/samples` otherwise. */
  constructor(private readonly api: ApiClient, private readonly fields?: FieldMapSource) {}

  get current(): SynopticField | null {
    return this.active;
  }

  /** Pressure alone on a build whose pressure field reads takes the dense lattice; everything else the 8 x 6 one. */
  private boxFor(build: PinnedBuild, raw: ViewportBounds, wantClouds: boolean, wantMslp: boolean): SampleBox {
    return scaleAdaptiveSampleBox(raw, wantMslp && !wantClouds && this.pressureFields.get(build.manifest.buildId) === true);
  }

  cancel(): void {
    this.pauseWarming();
    for (const entry of this.fgInflight.values()) entry.controller.abort();
    this.fgInflight.clear();
  }

  /** A step inside the current window keeps its batches until the clock settles. A jump, pan or build change drops them. */
  pauseWarming(nextFrame?: string): void {
    this.warmPlan = null;
    if (nextFrame && this.preferred.includes(nextFrame)) return;
    for (const controller of this.warmInflight.keys()) controller.abort();
    this.warmInflight.clear();
  }

  resetActive(): void {
    this.cancel();
    this.active = null;
  }

  dispose(): void {
    this.resetActive();
    this.cache.clear();
  }

  findCached(build: PinnedBuild, frame: string, raw: ViewportBounds, needed: SynopticChannelNeed = {}): SynopticField | null {
    const hasTotal = build.manifest.layers.includes('cloud-cover-total');
    const hasMslp = build.manifest.layers.includes('mslp-hpa');
    const wantClouds = hasTotal && (needed.needClouds ?? true);
    const wantMslp = hasMslp && (needed.needMslp ?? true);
    if (!wantClouds && !wantMslp) return null;

    const buildId = build.manifest.buildId;
    const box = this.boxFor(build, raw, wantClouds, wantMslp);
    const exactKey = `${buildId}:${frame}:${box.key}`;
    const exact = this.cache.get(exactKey);
    if (exact && fieldSatisfies(exact, wantClouds, wantMslp)) {
      this.touchCache(exactKey, exact);
      return exact;
    }
    for (const [key, candidate] of this.cache) {
      if (
        candidate.buildId === buildId
        && candidate.frame === frame
        && fieldSatisfies(candidate, wantClouds, wantMslp)
        && synopticFieldCoversView(candidate, raw)
      ) {
        this.touchCache(key, candidate);
        return candidate;
      }
    }
    return null;
  }

  /** Field for `frame` covering `raw`; `null` when the request failed, `undefined` when a newer foreground request evicted it. */
  async load(
    build: PinnedBuild,
    frame: string,
    raw: ViewportBounds,
    needed: SynopticChannelNeed = {}
  ): Promise<SynopticField | null | undefined> {
    const hasTotal = build.manifest.layers.includes('cloud-cover-total');
    const hasLow = build.manifest.layers.includes('cloud-cover-low');
    const hasMslp = build.manifest.layers.includes('mslp-hpa');
    const wantClouds = hasTotal && (needed.needClouds ?? true);
    const wantMslp = hasMslp && (needed.needMslp ?? true);
    if (!wantClouds && !wantMslp) return null;

    if (wantMslp && !wantClouds) await this.probePressureField(build, frame, raw);
    const hit = this.findCached(build, frame, raw, needed);
    if (hit) {
      this.active = hit;
      return hit;
    }

    const box = this.boxFor(build, raw, wantClouds, wantMslp);
    const buildId = build.manifest.buildId;
    const cacheKey = `${buildId}:${frame}:${box.key}`;
    const partial = this.cache.get(cacheKey);

    const fetchClouds = wantClouds && !partial?.hasClouds && !partial?.cloudsEvaluated;
    const fetchMslp = wantMslp && !partial?.hasMslp && !partial?.mslpEvaluated;
    const inflightKey = `${cacheKey}:${fetchClouds ? 'c' : ''}${fetchMslp ? 'p' : ''}`;

    const existing = this.fgInflight.get(inflightKey);
    if (existing) {
      const resolved = await existing.promise;
      if (resolved) this.active = resolved;
      return existing.controller.signal.aborted ? undefined : resolved;
    }
    // Warming keeps running: its requests are the next hours. A warming request for this hour may still be
    // queued behind foreground work, so ask in the foreground too; the API coalesces identical range reads in flight.

    while (this.fgInflight.size >= MAX_FOREGROUND_INFLIGHT) {
      const oldestKey = this.fgInflight.keys().next().value;
      if (oldestKey === undefined) break;
      this.fgInflight.get(oldestKey)?.controller.abort();
      this.fgInflight.delete(oldestKey);
    }

    const controller = new AbortController();
    const promise = this.fetchBatch(build, [frame], box, {
      fetchClouds,
      hasLow: fetchClouds && hasLow,
      fetchMslp
    }, controller.signal).then(fields => fields[0] ?? null).finally(() => {
      if (this.fgInflight.get(inflightKey)?.controller === controller) {
        this.fgInflight.delete(inflightKey);
      }
    });

    this.fgInflight.set(inflightKey, { promise, controller });
    const field = await promise;
    if (field) this.active = field;
    return controller.signal.aborted ? undefined : field;
  }

  /** The clock can settle after the sky idle timer. Resume only for the displayed anchor. */
  preferFrames(frames: readonly string[]): void {
    if (frames.length === this.preferred.length && frames.every((frame, i) => frame === this.preferred[i])) return;
    this.preferred = frames;
    for (const [controller, batch] of this.warmInflight) {
      if (batch.some(frame => frames.includes(frame))) continue;
      this.warmInflight.delete(controller);
      controller.abort();
    }
    this.pumpWarming();
  }

  warmHorizon(
    build: PinnedBuild,
    anchorFrame: string,
    raw: ViewportBounds,
    needed: SynopticChannelNeed
  ): void {
    const hasTotal = build.manifest.layers.includes('cloud-cover-total');
    const hasLow = build.manifest.layers.includes('cloud-cover-low');
    const hasMslp = build.manifest.layers.includes('mslp-hpa');
    const wantClouds = hasTotal && Boolean(needed.needClouds);
    const wantMslp = hasMslp && Boolean(needed.needMslp);
    if (!wantClouds && !wantMslp) {
      this.pauseWarming();
      return;
    }

    const box = this.boxFor(build, raw, wantClouds, wantMslp);
    const layerCount = (wantClouds ? (hasLow ? 2 : 1) : 0) + (wantMslp ? 1 : 0);
    const maxValues = build.manifest.descriptors.maxSampleValues || 256;
    const batchSize = Math.max(1, Math.min(6, Math.floor(maxValues / Math.max(1, MIN_LATTICE.cols * MIN_LATTICE.rows * layerCount))));
    this.warmPlan = { build, anchorFrame, raw, box, wantClouds, wantMslp, hasLow, batchSize, failed: new Set() };
    this.pumpWarming();
  }

  private pumpWarming(): void {
    const plan = this.warmPlan;
    if (!plan || this.preferred[0] !== plan.anchorFrame) return;
    while (this.warmPlan === plan && this.warmInflight.size < WARM_CONCURRENCY && plan.build.expiresAtMs > Date.now()) {
      const { build, box, wantClouds, wantMslp } = plan, buildId = build.manifest.buildId;
      const batch = this.preferred.filter(frame => {
        if (frame === plan.anchorFrame || plan.failed.has(frame)) return false;
        for (const warming of this.warmInflight.values()) if (warming.includes(frame)) return false;
        const key = `${buildId}:${frame}:${box.key}`;
        const exact = this.cache.get(key);
        if (exact && fieldSatisfies(exact, wantClouds, wantMslp)) return false;
        // Without touching the cache's order: warming must not keep fields alive.
        for (const field of this.cache.values()) {
          if (field.buildId === buildId && field.frame === frame && fieldSatisfies(field, wantClouds, wantMslp) && synopticFieldCoversView(field, plan.raw)) return false;
        }
        return true;
      }).slice(0, plan.batchSize);
      if (!batch.length) return;
      const controller = new AbortController();
      this.warmInflight.set(controller, batch);
      void this.fetchBatch(build, batch, box, { fetchClouds: wantClouds, hasLow: wantClouds && plan.hasLow, fetchMslp: wantMslp }, controller.signal, 'background').then(fields => {
        // An hour that failed is not asked again until warming is planned again.
        for (const frame of batch) if (!fields.some(field => field.frame === frame)) plan.failed.add(frame);
        return true;
      }, () => false).then(more => {
        if (!this.warmInflight.delete(controller)) return;
        // Background capacity is exhausted: later hours, of any plan, would fail the same way.
        if (more) this.pumpWarming(); else this.warmPlan = null;
      });
    }
  }

  private touchCache(key: string, field: SynopticField): void {
    this.cache.delete(key);
    this.cache.set(key, field);
  }

  private storeField(key: string, field: SynopticField): void {
    lruSet(this.cache, key, field, MAX_FIELD_CACHE);
  }

  private async fetchBatch(
    build: PinnedBuild,
    frames: readonly string[],
    box: SampleBox,
    spec: { fetchClouds: boolean; hasLow: boolean; fetchMslp: boolean },
    signal: AbortSignal,
    priority: RequestPriority = 'foreground'
  ): Promise<SynopticField[]> {
    const layers: LayerId[] = [];
    if (spec.fetchClouds) {
      layers.push('cloud-cover-total');
      if (spec.hasLow) layers.push('cloud-cover-low');
    }
    if (!spec.fetchClouds && !spec.fetchMslp || !frames.length) return [];

    try {
      // With clouds, the build has no cover field to read (`coarse`), so one `/samples` request carries both.
      const pressure = spec.fetchMslp && !spec.fetchClouds && this.fields ? await this.pressureField(build, frames, box, latticePoints(box, box), signal, priority) : null;
      // `/samples` reads 8 x 6 points over the same box, in one request, if the field could not be read.
      const lattice = pressure ? box : MIN_LATTICE, points = latticePoints(box, lattice);
      if (spec.fetchMslp && !pressure) layers.push('mslp-hpa');
      const res = layers.length ? await this.api.samples(build, { points, frames, layers, signal, priority }) : { points: [] };
      if (signal.aborted) return [];

      const buildId = build.manifest.buildId;
      const out: SynopticField[] = [];

      for (let fIdx = 0; fIdx < frames.length; fIdx++) {
        const frameId = frames[fIdx]!;
        const cacheKey = `${buildId}:${frameId}:${box.key}`;
        const cached = this.cache.get(cacheKey), prev = cached?.cols === lattice.cols && cached.rows === lattice.rows ? cached : undefined;

        const total = spec.fetchClouds
          ? new Float32Array(points.length).fill(Number.NaN)
          : (prev?.total ?? new Float32Array(points.length).fill(Number.NaN));
        const low = spec.fetchClouds
          ? new Float32Array(points.length).fill(Number.NaN)
          : (prev?.low ?? new Float32Array(points.length).fill(Number.NaN));
        const mslp = spec.fetchMslp
          ? new Float32Array(points.length).fill(Number.NaN)
          : (prev?.mslp ?? new Float32Array(points.length).fill(Number.NaN));

        let validCloudCells = 0;
        let validMslpCells = 0;
        for (let i = 0; i < res.points.length; i++) {
          const sampleFrames = res.points[i]!.sample.frames;
          const frameEntry = sampleFrames[fIdx]?.id === frameId
            ? sampleFrames[fIdx]
            : sampleFrames.find(entry => entry.id === frameId);
          const frameLayers = frameEntry?.layers;
          if (spec.fetchClouds) {
            const tVal = cellValue(frameLayers?.['cloud-cover-total']);
            const lVal = spec.hasLow ? cellValue(frameLayers?.['cloud-cover-low']) : null;
            total[i] = tVal === null ? Number.NaN : cloudFraction(tVal);
            low[i] = lVal === null ? Number.NaN : cloudFraction(lVal);
            if (tVal !== null) validCloudCells++;
          }
          if (spec.fetchMslp && !pressure) mslp[i] = cellValue(frameLayers?.['mslp-hpa']) ?? Number.NaN;
        }
        if (pressure) mslp.set(pressure[fIdx]!);
        if (spec.fetchMslp) {
          for (let i = 0; i < mslp.length; i++) {
            if (mslp[i]! > 850 && mslp[i]! < 1090) validMslpCells++;
            else mslp[i] = Number.NaN;
          }
        }

        const hasClouds = (spec.fetchClouds && validCloudCells > 0) || Boolean(prev?.hasClouds);
        const hasMslp = (spec.fetchMslp && validMslpCells > 0) || Boolean(prev?.hasMslp);
        const cloudsEvaluated = spec.fetchClouds || Boolean(prev?.cloudsEvaluated);
        const mslpEvaluated = spec.fetchMslp || Boolean(prev?.mslpEvaluated);
        // Bump id suffix if upgraded in place so downstream contour caches key cleanly on channel presence.
        const field: SynopticField = {
          id: `${cacheKey}:${hasClouds ? 'c' : ''}${hasMslp ? 'p' : ''}`,
          buildId,
          frame: frameId,
          cols: lattice.cols,
          rows: lattice.rows,
          west: box.west,
          south: box.south,
          east: box.east,
          north: box.north,
          total,
          low,
          mslp,
          hasClouds,
          hasMslp,
          cloudsEvaluated,
          mslpEvaluated
        };
        this.storeField(cacheKey, field);
        out.push(field);
      }
      return out;
    } catch (error) {
      if (priority === 'background' && error instanceof ForecastCapacityError) throw error;
      return [];
    }
  }

  /** Finds out once per build, from one coarse chunk, whether its pressure field reads; a failed read finds out nothing. */
  private probePressureField(build: PinnedBuild, frame: string, raw: ViewportBounds): Promise<void> {
    const buildId = build.manifest.buildId, fields = this.fields;
    if (!fields || this.pressureFields.has(buildId)) return Promise.resolve();
    let probe = this.pressureProbes.get(buildId);
    if (!probe) {
      const { bounds, metresPerPixel } = fieldView(scaleAdaptiveSampleBox(raw, false), PRESSURE_TEXELS);
      probe = fields.load({ build, frame, layer: 'mslp-hpa', bounds, metresPerPixel, priority: 'foreground', signal: new AbortController().signal }).then(mosaic => {
        this.pressureFields.set(buildId, mosaic !== 'unavailable');
        if (mosaic !== 'unavailable') mosaic.release();
      }, () => {}).finally(() => this.pressureProbes.delete(buildId));
      this.pressureProbes.set(buildId, probe);
    }
    return probe;
  }

  /** Pressure (hPa, NaN unknown) at `points` for each of `frames`, read from the map-data field; null where the build has none or a read fails. */
  private async pressureField(
    build: PinnedBuild,
    frames: readonly string[],
    box: SampleBox,
    points: readonly { lat: number; lon: number }[],
    signal: AbortSignal,
    priority: RequestPriority
  ): Promise<Float32Array[] | null> {
    const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
    if (!this.fields || !grid) return null;
    const { bounds, metresPerPixel } = fieldView(box, PRESSURE_TEXELS), geometry = prepareGridGeometry(grid);
    const read = (frame: string) => this.fields!.load({ build, frame, layer: 'mslp-hpa', bounds, metresPerPixel, priority, signal });
    const mosaics = await Promise.allSettled(frames.map(read));
    try {
      const out: Float32Array[] = [];
      for (const settled of mosaics) {
        if (signal.aborted) throw signal.reason;
        // Offline (packs leave the field out), out of preparation room, or any other failure: `/samples`, as before.
        if (settled.status === 'rejected') return null;
        this.pressureFields.set(build.manifest.buildId, settled.value !== 'unavailable');
        if (settled.value === 'unavailable') return null;
        const mosaic = settled.value;
        out.push(Float32Array.from(points, ({ lat, lon }) => sampleFieldMosaic(mosaic, grid, geometry, lat, lon) ?? Number.NaN));
      }
      return out;
    } finally {
      for (const settled of mosaics) if (settled.status === 'fulfilled' && settled.value !== 'unavailable') settled.value.release();
    }
  }
}
