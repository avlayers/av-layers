import { comparableRuns, pointHourStars, previousRun, type ApiClient, type GeoPoint, type PinnedBuild, type PointHourStars } from '@av/client';
import type { StarPaint } from '../features/timeline/timeline-controller';
import { lruSet } from '../platform/lru';

/** The previous run's stars at one place, beside the build they compare with (`StarPaint.previous`). */
type PreviousStars = NonNullable<StarPaint['previous']>;
type Stars = ReadonlyMap<string, PointHourStars>;

interface PreviousStarsOptions {
  readonly api: Pick<ApiClient, 'run' | 'fieldSeries'>;
  /** The rail's own star series by `buildId|lat|lon`: after Update the outgoing build's are there already. */
  readonly series: ReadonlyMap<string, Stars>;
  /** A read finished: paint again. */
  readonly changed: () => void;
  readonly now?: () => number;
  readonly online?: () => boolean;
}

const BUILDS = 3, POINTS = 12;
const keyOf = (build: PinnedBuild, at: GeoPoint) => `${build.manifest.buildId}|${at.lat}|${at.lon}`;
const span = (frame: PinnedBuild['manifest']['frames'][number]) => `${Date.parse(frame.intervalStart)}/${Date.parse(frame.intervalEnd)}`;

/** Reads by `keyOf`: the previous stars, or null for none (no comparable previous run, or one failed attempt). */
const results = new Map<string, PreviousStars | null>();
const listeners = new Set<() => void>();

/** The previous run's stars the rail read for `build` at `at`, if any: the open point's Windgram marks with them. */
export const previousAt = (build: PinnedBuild, at: GeoPoint): PreviousStars | null => results.get(keyOf(build, at)) ?? null;

/** Calls `listener` after each finished read; returns the unsubscribe. */
export function onPrevious(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Reads the previous run's stars for GFS outlook marks (`outlookShifts`), one place at a time, at background priority.
 * The previous run is `previousRun`'s pick, or a later-listed build of the same cycle when only that one rates stars
 * alike (`comparableRuns`: a hand re-run after a science merge). Its manifest is read once, a build the rail showed (the
 * outgoing one after Update) is reused, and each pair gets one attempt: a failure, offline or from a pack, marks nothing.
 */
export function createPreviousStars(options: PreviousStarsOptions): { get(build: PinnedBuild, at: GeoPoint): PreviousStars | undefined; cancel(): void } {
  const now = options.now ?? Date.now, online = options.online ?? (() => globalThis.navigator?.onLine !== false);
  const builds = new Map<string, Promise<PinnedBuild | null>>();
  let request: { key: string; controller: AbortController } | null = null;

  /** Whether `entry` is still readable for 10 minutes: checked again before each read, as it may expire in between. */
  const readable = (build: PinnedBuild, entry: NonNullable<ReturnType<typeof previousRun>>) => previousRun({ ...build, retained: [entry] }, now()) !== null;

  function manifest(build: PinnedBuild, buildId: string): Promise<PinnedBuild | null> {
    let read = builds.get(buildId);
    if (!read) lruSet(builds, buildId, read = options.api.run(build.manifest.model, buildId, { priority: 'background' }).catch(() => null), BUILDS);
    return read;
  }

  async function read(build: PinnedBuild, at: GeoPoint, signal: AbortSignal): Promise<PreviousStars | null> {
    let retained = build.retained ?? [], entry = previousRun(build, now());
    const cycle = entry?.cycle;
    for (; entry && entry.cycle === cycle; entry = previousRun({ ...build, retained }, now())) {
      const pick: NonNullable<typeof entry> = entry;
      retained = retained.filter(other => other !== pick);
      const was = await manifest(build, pick.buildId);
      signal.throwIfAborted();
      if (!was || !comparableRuns(build, was)) continue;
      if (!readable(build, pick)) return null;
      const cached = options.series.get(keyOf(was, at));
      if (cached) return { now: build, build: was, stars: cached };
      // Only the frames past the map are compared: the previous run's frames over the same intervals.
      const frames = build.manifest.frames, tail = new Set(frames.slice(build.manifest.mapFrameCount ?? frames.length).map(span));
      const ids = was.manifest.frames.filter(frame => tail.has(span(frame))).map(frame => frame.id);
      if (!ids.length) return null;
      const payload = await options.api.fieldSeries(was, { ...at, layers: ['star-rating'], frames: ids, priority: 'background', signal });
      return { now: build, build: was, stars: new Map(payload.frames.map(frame => [frame.id, pointHourStars(frame)])) };
    }
    return null;
  }

  function cancel(): void {
    request?.controller.abort();
    request = null;
  }

  return {
    cancel,
    /** The previous stars for `build` at `at` once read; otherwise starts the read (cancelling another place's). */
    get(build, at) {
      lruSet(builds, build.manifest.buildId, Promise.resolve(build), BUILDS);
      const key = keyOf(build, at);
      if (results.has(key)) return results.get(key) ?? undefined;
      if (request?.key === key || !online()) return undefined;
      cancel();
      const controller = new AbortController();
      request = { key, controller };
      void read(build, at, controller.signal).catch(() => null).then(result => {
        if (controller.signal.aborted) return;
        lruSet(results, key, result, POINTS);
        request = null;
        options.changed();
        for (const listener of listeners) listener();
      });
      return undefined;
    }
  };
}
