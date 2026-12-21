import { computed, effect, untracked, type ReadonlySignal } from '@preact/signals';
import { assessHour, pointHourStars, type ApiClient, type GeoPoint, type PinnedBuild, type PointHourStars } from '@av/client';
import { primaryHazard, type HazardCause } from '../features/point/hazard-items';
import type { PointHour } from '../features/point/point-session';
import type { PreviousStarsSource } from './previous-stars';
import type { StarPaint } from '../features/timeline/timeline-types';
import type { PreviewStore } from '../stores/app-store';
import { lruSet } from '../platform/lru';

type Forecast = Pick<PreviewStore['view']['forecast']['value'], 'build' | 'resolving' | 'pendingModel'>;
const waitingForRun = (forecast: Forecast) => !forecast.build && (forecast.resolving || forecast.pendingModel !== null);

/** The open point's hours, otherwise one background sample at the settled map centre. */
interface ClockStarsOptions {
  readonly api: Pick<ApiClient, 'fieldSeries' | 'run'> | undefined;
  readonly forecast: () => Forecast;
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
type Ratings = Pick<StarPaint, 'stars' | 'causes' | 'storms'>;
const EMPTY: Ratings = { stars: new Map() };

export function createClockStars(options: ClockStarsOptions): {
  refresh(): void; moved(): void; settled(): void;
  /** The previous run's stars for the open point's Windgram; none (and nothing loaded) off GFS with outlook days. */
  previous(): Promise<PreviousStarsSource | undefined> | undefined;
  /** Where the painted marks were read, if the Clock shows any: a marked chip opens its Windgram there. */
  sampled(): GeoPoint | undefined;
} {
  const cache = new Map<string, Ratings>();
  let applied: unknown[] = [], timer: ReturnType<typeof setTimeout> | null = null;
  let request: { key: string; controller: AbortController } | null = null, failed: string | null = null;
  let lastHours: readonly PointHour[] | null = null, moving = false;
  let pointMemo: Ratings | null = null;
  let previous: Previous | undefined, importing: Promise<Previous | undefined> | undefined, sampled: GeoPoint | undefined;

  function target(): { key: string; at: GeoPoint; build: PinnedBuild } | null {
    const build = options.forecast().build;
    if (!options.api || !build?.manifest.layers.includes('star-rating')) return null;
    const at = options.centre();
    if (!at) return null;
    return { key: `${build.manifest.buildId}|${at.lat}|${at.lon}`, at, build };
  }

  /** The previous run's stars, read lazily: only a GFS build with outlook days (frames past the map) loads them. */
  function source(): Promise<Previous | undefined> | undefined {
    const build = options.forecast().build;
    if (!options.api || !build?.retained || !(build.manifest.mapFrameCount! < build.manifest.frames.length)) { previous?.cancel(); return; }
    return importing ??= import('./previous-stars').then(({ createPreviousStars }) => {
      previous = createPreviousStars({ api: options.api!, series: cache, changed: refresh });
      refresh();
      return previous;
    }, () => undefined);
  }

  function show(ratings: Ratings | null, state: StarPaint['state'], at?: GeoPoint): void {
    const palette = options.palette(), was = state === 'ready' && at && source() ? previous?.get(options.forecast().build!, at) : undefined;
    const next = [ratings, state, palette.colors.join(), was];
    sampled = was && at;
    if (next.every((value, i) => value === applied[i])) return;
    applied = next;
    options.apply(ratings ? { ...ratings, palette, state, previous: was } : null);
  }

  function cancel(): void {
    request?.controller.abort(); request = null;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function refresh(): void {
    if (options.signal.aborted) return;
    const hours = options.pointHours(), closed = lastHours !== null && hours === null;
    if (hours !== lastHours) pointMemo = null;
    lastHours = hours;
    if (hours !== null) {
      cancel();
      if (options.pointFailed?.()) { show(EMPTY, 'unavailable'); return; }
      if (!pointMemo) {
        const stars = new Map<string, PointHourStars>(), storms = new Set<string>(), causes = new Map<string, HazardCause>();
        for (const hour of hours) {
          stars.set(hour.id, hour.stars);
          if (hour.storm) storms.add(hour.id);
          if (hour.cause) causes.set(hour.id, hour.cause);
        }
        pointMemo = { stars, storms, causes };
      }
      show(pointMemo, hours.length ? 'ready' : 'loading', options.point?.());
      return;
    }
    const want = target();
    if (request && request.key !== want?.key) cancel();
    if (!want) {
      if (waitingForRun(options.forecast())) show(EMPTY, 'loading');
      else show(null, 'unavailable');
      return;
    }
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
      const layers = want.build.manifest.layers.filter(layer => layer === 'star-rating' || layer === 'star-rating-reason');
      const payload = await options.api!.fieldSeries(want.build, { ...want.at, layers, frames, priority: 'background', signal: controller.signal });
      if (controller.signal.aborted || options.signal.aborted || target()?.key !== want.key) return;
      const stars = new Map<string, PointHourStars>(), causes = new Map<string, HazardCause>();
      for (const frame of payload.frames) {
        const value = pointHourStars(frame);
        stars.set(frame.id, value);
        if (value === 'hazard') {
          const cause = primaryHazard(assessHour(frame, want.build));
          if (cause) causes.set(frame.id, cause);
        }
      }
      lruSet(cache, want.key, { stars, causes }, CACHE_POINTS);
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
    moved() {
      // Every frame of a pan: once the lanes wait, later frames have nothing to change and must not read layout for the centre.
      const waiting = moving && applied[1] === 'loading';
      moving = true;
      if (options.pointHours() === null && !waiting) { cancel(); previous?.cancel(); refresh(); }
    },
    settled() { moving = false; refresh(); schedule(); }
  };
}

/**
 * Refreshes the stars when the build, the first load, the theme or the open place changes, and settles them on a new build.
 * Only those: the forecast and intent signals change whole with every scrubbed hour, and a refresh reads the map's centre.
 */
export function followClockStars(
  view: { forecast: ReadonlySignal<Forecast>; intent: ReadonlySignal<{ theme: unknown }>; point: ReadonlySignal<{ open: boolean; hours?: unknown; failed?: unknown }> },
  stars: { refresh(): void; settled(): void }
): () => void {
  const slices = [computed(() => view.forecast.value.build), computed(() => waitingForRun(view.forecast.value)), computed(() => view.intent.value.theme), computed(() => view.point.value.open), computed(() => view.point.value.hours), computed(() => view.point.value.failed)];
  let settledFor: unknown = null;
  return effect(() => {
    const [build] = slices.map(slice => slice.value);
    // Untracked: `refresh` reads those same signals whole.
    untracked(() => {
      stars.refresh();
      if (build !== settledFor) { settledFor = build; stars.settled(); }
    });
  });
}
