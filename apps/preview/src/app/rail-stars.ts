import { pointHourStars, type ApiClient, type GeoPoint, type PinnedBuild, type PointHourStars } from '@av/client';
import { inStarWindow } from '../features/point/day-strip';
import type { PointHour } from '../features/point/point-session';
import type { PreviousStarsSource } from './previous-stars';
import type { StarPaint } from '../features/timeline/timeline-controller';
import { lruSet } from '../platform/lru';

/** The open point's hours, otherwise one background sample at the settled map centre. */
interface RailStarsOptions {
  readonly api: Pick<ApiClient, 'fieldSeries' | 'run'> | undefined;
  readonly build: () => PinnedBuild | null;
  readonly centre: () => GeoPoint | null;
  /** The open point, whose hours `pointHours` gives. */
  readonly point?: () => GeoPoint | undefined;
  /** Current build's open point hours; empty while loading, null with no point open. */
  readonly pointFailed?: () => boolean;
  readonly pointHours: () => readonly PointHour[] | null;
  readonly palette: () => StarPaint['palette'];
  readonly apply: (paint: StarPaint | null) => void;
  readonly signal: AbortSignal;
}

type Previous = ReturnType<typeof import('./previous-stars').createPreviousStars>;

const SETTLE_MS = 600, CACHE_POINTS = 12;
const EMPTY: ReadonlyMap<string, PointHourStars> = new Map();

export function createRailStars(options: RailStarsOptions): {
  refresh(): void; moved(): void; settled(): void;
  /** The previous run's stars for the open point's Windgram; none (and nothing loaded) off GFS with outlook days. */
  previous(): Promise<PreviousStarsSource | undefined> | undefined;
  /** Where the painted marks were read, if the rail shows any: a marked chip opens its Windgram there. */
  sampled(): GeoPoint | undefined;
} {
  const cache = new Map<string, ReadonlyMap<string, PointHourStars>>();
  let applied: unknown[] = [], timer: ReturnType<typeof setTimeout> | null = null;
  let request: { key: string; controller: AbortController } | null = null, failed: string | null = null;
  let lastHours: readonly PointHour[] | null = null, moving = false;
  let pointMemo: { hours: readonly PointHour[]; stars: ReadonlyMap<string, PointHourStars>; steps: ReadonlyMap<string, number> } | null = null;
  let previous: Previous | undefined, importing: Promise<Previous | undefined> | undefined, sampled: GeoPoint | undefined;

  function target(): { key: string; at: GeoPoint; build: PinnedBuild } | null {
    const build = options.build(), at = options.centre();
    if (!options.api || !build?.manifest.layers.includes('star-rating') || !at) return null;
    return { key: `${build.manifest.buildId}|${at.lat}|${at.lon}`, at, build };
  }

  /** The previous run's stars, read lazily: only a GFS build with outlook days (frames past the map) loads them. */
  function source(): Promise<Previous | undefined> | undefined {
    const build = options.build();
    if (!options.api || !build?.retained || !(build.manifest.mapFrameCount! < build.manifest.frames.length)) { previous?.cancel(); return; }
    return importing ??= import('./previous-stars').then(({ createPreviousStars }) => {
      previous = createPreviousStars({ api: options.api!, series: cache, changed: refresh });
      refresh();
      return previous;
    }, () => undefined);
  }

  function show(stars: ReadonlyMap<string, PointHourStars> | null, state: StarPaint['state'], at?: GeoPoint, windowSteps?: ReadonlyMap<string, number>): void {
    const palette = options.palette(), was = state === 'ready' && at && source() ? previous?.get(options.build()!, at) : undefined;
    const next = [stars, state, palette.colors.join(), palette.hatch, was];
    sampled = was && at;
    if (next.every((value, i) => value === applied[i])) return;
    applied = next;
    options.apply(stars ? { stars, palette, state, previous: was, windowSteps } : null);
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
      if (options.pointFailed?.()) { show(EMPTY, 'unavailable'); return; }
      if (pointMemo?.hours !== hours) {
        const stars = new Map<string, PointHourStars>(), steps = new Map<string, number>();
        for (const hour of hours) {
          stars.set(hour.id, hour.stars);
          if (inStarWindow(hour)) steps.set(hour.id, hour.stepMs ?? 3_600_000);
        }
        pointMemo = { hours, stars, steps };
      }
      show(pointMemo.stars, hours.length ? 'ready' : 'loading', options.point?.(), pointMemo.steps);
      return;
    }
    const want = target();
    if (request && request.key !== want?.key) cancel();
    if (!want) { show(null, 'unavailable'); return; }
    const cached = cache.get(want.key);
    show(cached ?? EMPTY, cached ? 'ready' : failed === want.key ? 'unavailable' : 'loading', want.at);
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
      // Every frame: the map hours and the outlook chips past them.
      const frames = want.build.manifest.frames.map(frame => frame.id);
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

  options.signal.addEventListener('abort', () => { cancel(); previous?.cancel(); }, { once: true });
  return {
    refresh,
    previous: source,
    sampled: () => sampled,
    moved() { moving = true; if (options.pointHours() === null) { cancel(); previous?.cancel(); refresh(); } },
    settled() { moving = false; refresh(); schedule(); }
  };
}
