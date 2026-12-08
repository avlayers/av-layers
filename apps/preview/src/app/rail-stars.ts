import { pointHourStars, type ApiClient, type GeoPoint, type PinnedBuild, type PointHourStars } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import type { PointHour } from '../features/point/point-session';
import type { StarPaint } from '../features/timeline/timeline-controller';
import { lruSet } from '../platform/lru';

/** The open point's hours, otherwise one background sample at the settled map centre. */
interface RailStarsOptions {
  readonly api: Pick<ApiClient, 'fieldSeries'> | undefined;
  readonly build: () => PinnedBuild | null;
  readonly centre: () => GeoPoint | null;
  /** Current build's open point hours; empty while loading, null with no point open. */
  readonly pointFailed?: () => boolean;
  readonly pointHours: () => readonly PointHour[] | null;
  readonly palette: () => StarPaint['palette'];
  readonly apply: (paint: StarPaint | null) => void;
  readonly signal: AbortSignal;
}

const SETTLE_MS = 600, CACHE_POINTS = 12;
const EMPTY: ReadonlyMap<string, PointHourStars> = new Map();

export function createRailStars(options: RailStarsOptions): { refresh(): void; moved(): void; settled(): void } {
  const cache = new Map<string, ReadonlyMap<string, PointHourStars>>();
  let applied: unknown[] = [], timer: ReturnType<typeof setTimeout> | null = null;
  let request: { key: string; controller: AbortController } | null = null, failed: string | null = null;
  let lastHours: readonly PointHour[] | null = null, moving = false;
  let pointMemo: { hours: readonly PointHour[]; stars: ReadonlyMap<string, PointHourStars> } | null = null;

  function target(): { key: string; at: GeoPoint; build: PinnedBuild } | null {
    const build = options.build(), at = options.centre();
    if (!options.api || !build?.manifest.layers.includes('star-rating') || !at) return null;
    return { key: `${build.manifest.buildId}|${at.lat}|${at.lon}`, at, build };
  }

  function show(stars: ReadonlyMap<string, PointHourStars> | null, state: StarPaint['state']): void {
    const palette = options.palette(), next = [stars, state, palette.colors.join(), palette.hatch];
    if (next.every((value, i) => value === applied[i])) return;
    applied = next;
    options.apply(stars ? { stars, palette, state } : null);
  }

  function cancel(): void {
    request?.controller.abort(); request = null;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function refresh(): void {
    if (options.signal.aborted) return;
    const hours = options.pointHours(), closed = lastHours !== null && hours === null;
    lastHours = hours;
    if (hours !== null) {
      cancel();
      if (pointMemo?.hours !== hours) pointMemo = { hours, stars: new Map(hours.map(hour => [hour.id, hour.stars])) };
      show(pointMemo.stars, hours.length ? 'ready' : options.pointFailed?.() ? 'unavailable' : 'loading');
      return;
    }
    const want = target();
    if (request && request.key !== want?.key) cancel();
    if (!want) { show(null, 'unavailable'); return; }
    const cached = cache.get(want.key);
    show(cached ?? EMPTY, cached ? 'ready' : failed === want.key ? 'unavailable' : 'loading');
    if (closed && !cached && !moving) schedule();
  }

  async function load(): Promise<void> {
    timer = null;
    const want = target();
    if (!want || cache.has(want.key) || options.pointHours() !== null) { refresh(); return; }
    request?.controller.abort();
    const controller = new AbortController();
    request = { key: want.key, controller };
    try {
      const frames = renderedFrames(want.build.manifest).map(frame => frame.id);
      const payload = await options.api!.fieldSeries(want.build, { ...want.at, layers: ['star-rating'], frames, priority: 'background', signal: controller.signal });
      if (controller.signal.aborted || options.signal.aborted || target()?.key !== want.key) return;
      lruSet(cache, want.key, new Map(payload.frames.map(frame => [frame.id, pointHourStars(frame)])), CACHE_POINTS);
      failed = null;
    } catch {
      if (!controller.signal.aborted) failed = want.key;
    } finally {
      if (request?.controller === controller) request = null;
      refresh();
    }
  }

  function schedule(): void {
    if (options.signal.aborted) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => void load(), SETTLE_MS);
  }

  options.signal.addEventListener('abort', cancel, { once: true });
  return {
    refresh,
    moved() { moving = true; if (options.pointHours() === null) { cancel(); refresh(); } },
    settled() { moving = false; refresh(); schedule(); }
  };
}
