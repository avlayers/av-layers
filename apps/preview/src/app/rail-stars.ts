import { pointHourStars, type ApiClient, type GeoPoint, type PinnedBuild, type PointHourStars } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import type { PointHour } from '../features/point/point-session';
import type { StarPaint } from '../features/timeline/timeline-controller';
import { lruSet } from '../platform/lru';

/**
 * The rail's star colours: an open point's hours (as they load), otherwise the stars at the visible map centre, read with
 * one background `/sample` per settled 0.05° cell. A place the map has left keeps its colours faded until the new place's arrive.
 */
interface RailStarsOptions {
  /** Absent in the offline fixture: only point hours colour the rail. */
  readonly api: Pick<ApiClient, 'fieldSeries'> | undefined;
  readonly build: () => PinnedBuild | null;
  readonly centre: () => GeoPoint | null;
  /** The open point's hours, or null with no point open. */
  readonly pointHours: () => readonly PointHour[] | null;
  readonly palette: () => StarPaint['palette'];
  readonly apply: (paint: StarPaint | null) => void;
  readonly signal: AbortSignal;
}

const SETTLE_MS = 600;
const CACHE_CELLS = 12;

const cell = (value: number) => Number((Math.round(value * 20) / 20).toFixed(2));

export function createRailStars(options: RailStarsOptions): { refresh(): void; moved(): void; settled(): void } {
  const cache = new Map<string, ReadonlyMap<string, PointHourStars>>();
  let shown: { key: string; stars: ReadonlyMap<string, PointHourStars> } | null = null;
  let applied: unknown[] = [], timer: ReturnType<typeof setTimeout> | null = null, request: AbortController | null = null;

  /** The cache key and rounded point for the current centre, or null when no request can be made. */
  function target(): { key: string; at: GeoPoint; build: PinnedBuild } | null {
    const build = options.build();
    if (!options.api || !build?.manifest.layers.includes('star-rating')) return null;
    const centre = options.centre();
    if (!centre) return null;
    const at = { lat: cell(centre.lat), lon: cell(centre.lon) };
    return { key: `${build.manifest.buildId}|${at.lat}|${at.lon}`, at, build };
  }

  function show(stars: ReadonlyMap<string, PointHourStars> | null, stale: boolean): void {
    // The palette is rebuilt on each call: compare its colours, not the array.
    const palette = options.palette(), next = [stars, stale, palette.colors.join(), palette.hatch];
    if (next.every((value, i) => value === applied[i])) return;
    applied = next;
    options.apply(stars ? { stars, palette, stale } : null);
  }

  let lastHours: readonly PointHour[] | null = null;
  function refresh(): void {
    if (options.signal.aborted) return;
    const hours = options.pointHours(), closed = lastHours !== null && hours === null;
    lastHours = hours;
    if (hours?.length) { show(pointStars(hours), false); return; }
    const want = target(), cached = want ? cache.get(want.key) : undefined;
    // No star layer in this build: nothing to fade.
    if (!want && hours === null) { shown = null; show(null, false); return; }
    if (want && cached) shown = { key: want.key, stars: cached };
    // A point card that closed over a new place: fetch it now rather than at the next pan.
    else if (want && closed) schedule();
    // A point still loading, or a new centre, keeps the last colours faded.
    show(shown?.stars ?? null, !cached || hours !== null);
  }

  let pointMemo: { hours: readonly PointHour[]; stars: ReadonlyMap<string, PointHourStars> } | null = null;
  function pointStars(hours: readonly PointHour[]): ReadonlyMap<string, PointHourStars> {
    if (pointMemo?.hours !== hours) pointMemo = { hours, stars: new Map(hours.map(hour => [hour.id, hour.stars])) };
    return pointMemo.stars;
  }

  async function load(): Promise<void> {
    timer = null;
    const want = target();
    if (!want || cache.has(want.key) || options.pointHours() !== null) { refresh(); return; }
    request?.abort();
    const controller = request = new AbortController();
    try {
      const frames = renderedFrames(want.build.manifest).map(frame => frame.id);
      const payload = await options.api!.fieldSeries(want.build, { ...want.at, layers: ['star-rating'], frames, priority: 'background', signal: controller.signal });
      lruSet(cache, want.key, new Map(payload.frames.map(frame => [frame.id, pointHourStars(frame)])), CACHE_CELLS);
    } catch {
      // Aborted, expired or offline: the faded colours stay until a later settle succeeds.
      return;
    } finally {
      if (request === controller) request = null;
    }
    refresh();
  }

  function schedule(): void {
    if (options.signal.aborted) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => void load(), SETTLE_MS);
  }

  options.signal.addEventListener('abort', () => { request?.abort(); if (timer !== null) clearTimeout(timer); }, { once: true });
  return {
    refresh,
    /** The centre is moving: fade as soon as it leaves the shown cell, and drop a request for the old one. */
    moved() {
      if (options.pointHours() !== null) return;
      // A read for the place being left is dropped; the next settle asks again.
      request?.abort();
      if (timer !== null) { clearTimeout(timer); timer = null; }
      if (!shown || applied[1] === true) return;
      const want = target();
      if (want && want.key !== shown.key) show(shown.stars, true);
    },
    settled: schedule
  };
}
