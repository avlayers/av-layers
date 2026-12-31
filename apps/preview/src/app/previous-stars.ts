import { comparableRuns, eligibleRun, hourlyFrameCount, outlookShiftKit as kit, pointHourStars, previousRun, type ApiClient, type GeoPoint, type PinnedBuild, type PointHourStars } from '@av/client';
import type { StarPaint } from '../features/timeline/timeline-types';
import { lruSet } from '../platform/lru';

/** The previous run's stars at one place, beside the build they compare with (`StarPaint.previous`). */
type PreviousStars = NonNullable<StarPaint['previous']>;
type Stars = ReadonlyMap<string, PointHourStars>;
interface ResultEntry {
  readonly build: PinnedBuild;
  readonly value: PreviousStars | null;
  readonly eligible: ReadonlySet<string>;
}

interface PreviousStarsOptions {
  readonly api: Pick<ApiClient, 'run' | 'fieldSeries'> & Partial<Pick<ApiClient, 'isWithdrawn' | 'onWithdrawal'>>;
  /** the Clock's own star series by `buildId|lat|lon`: after Update the outgoing build's are there already. */
  readonly series: ReadonlyMap<string, Stars>;
  /** A read finished: paint again. */
  readonly changed: () => void;
  readonly now?: () => number;
  readonly online?: () => boolean;
  readonly signal?: AbortSignal;
}

/** What the open point's Windgram reads: the stars the Clock read for its build and place, and when a read finishes. */
export interface PreviousStarsSource {
  at(build: PinnedBuild, at: GeoPoint): PreviousStars | null;
  /** Calls `listener` after each finished read; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

const BUILDS = 3, POINTS = 12, RETRY_MS = 60_000;
const keyOf = (build: PinnedBuild, at: GeoPoint) => `${build.manifest.buildId}|${at.lat}|${at.lon}`;
const span = (frame: PinnedBuild['manifest']['frames'][number]) => `${Date.parse(frame.intervalStart)}/${Date.parse(frame.intervalEnd)}`;

/**
 * Reads the previous run's stars for GFS outlook marks (`outlookShifts`), one place at a time, at background priority.
 * The previous run is `previousRun`'s pick, or a later-listed build of the same cycle when only that one rates stars
 * alike (`comparableRuns`: a hand re-run after a science merge). Its manifest is read once, a build the Clock showed (the
 * outgoing one after Update) is reused. Offline nothing is read; a failed read (a 5xx, or a pack's build) marks nothing
 * at that place and is tried again at the first paint a minute or more later (a place opening, the theme, the page or
 * the network coming back). Its chunk (with `outlookShifts`) loads only for
 * GFS: keep other models from importing it.
 */
export function createPreviousStars(options: PreviousStarsOptions): PreviousStarsSource & { get(build: PinnedBuild, at: GeoPoint): PreviousStars | undefined; cancel(): void } {
  const now = options.now ?? Date.now, online = options.online ?? (() => globalThis.navigator?.onLine !== false);
  const builds = new Map<string, Promise<PinnedBuild>>();
  /** Reads by `keyOf`: the previous stars, or null for none (no comparable previous run, or a failed read until `retry`). */
  const results = new Map<string, ResultEntry>(), retry = new Map<string, number>(), listeners = new Set<() => void>();
  let request: { key: string; eligibleKey: string; controller: AbortController } | null = null;

  const eligible = (build: PinnedBuild, id: string) => eligibleRun(build, id, options.api);
  const eligibleIds = (build: PinnedBuild) => new Set((build.retained ?? []).filter(row => eligible(build, row.buildId)).map(row => row.buildId));
  const eligibleKey = (ids: ReadonlySet<string>) => [...ids].join(',');
  const notify = () => {
    options.changed();
    for (const listener of listeners) listener();
  };
  const valid = (entry: ResultEntry, build: PinnedBuild) => {
    if (entry.value && !eligible(build, entry.value.build.manifest.buildId)) return false;
    for (const row of build.retained ?? []) if (eligible(build, row.buildId) && !entry.eligible.has(row.buildId)) return false;
    return true;
  };

  /** Whether `entry` is still readable for 10 minutes: checked again before each read, as it may expire or be withdrawn in between. */
  const readable = (build: PinnedBuild, entry: NonNullable<ReturnType<typeof previousRun>>) =>
    previousRun({ ...build, retained: [entry] }, now(), { api: options.api }) !== null;

  function manifest(build: PinnedBuild, buildId: string): Promise<PinnedBuild> {
    let read = builds.get(buildId);
    if (!read) {
      lruSet(builds, buildId, read = options.api.run(build.manifest.model, buildId, { priority: 'background' }), BUILDS);
      // Forgotten when it fails, so a later read tries again: one 5xx must not end the marks for the session.
      read.catch(() => { if (builds.get(buildId) === read) builds.delete(buildId); });
    }
    return read;
  }

  async function read(build: PinnedBuild, at: GeoPoint, signal: AbortSignal): Promise<PreviousStars | null> {
    let retained = build.retained ?? [], entry = previousRun(build, now(), { api: options.api });
    let lockedCycle: string | undefined;
    for (; entry && (!lockedCycle || entry.cycle === lockedCycle); entry = previousRun({ ...build, retained }, now(), { api: options.api })) {
      const pick: NonNullable<typeof entry> = entry;
      retained = retained.filter(other => other !== pick);
      const was = await manifest(build, pick.buildId);
      signal.throwIfAborted();
      if (!eligible(build, pick.buildId)) continue;
      if (!comparableRuns(build, was)) { lockedCycle = pick.cycle; continue; }
      if (!readable(build, pick)) return null;
      const cached = options.series.get(keyOf(was, at));
      if (cached) return { now: build, build: was, stars: cached, kit };
      // Only the outlook's frames, past the hourly map, are compared: the previous run's frames over the same intervals.
      const frames = build.manifest.frames, tail = new Set(frames.slice(hourlyFrameCount(build.manifest)).map(span));
      const ids = was.manifest.frames.filter(frame => tail.has(span(frame))).map(frame => frame.id);
      if (!ids.length) return null;
      const payload = await options.api.fieldSeries(was, { ...at, layers: ['star-rating'], frames: ids, priority: 'background', signal });
      signal.throwIfAborted();
      if (!eligible(build, pick.buildId)) continue;
      return { now: build, build: was, stars: new Map(payload.frames.map(frame => [frame.id, pointHourStars(frame, was)])), kit };
    }
    return null;
  }

  function cancel(): void {
    request?.controller.abort();
    request = null;
  }

  const stop = options.signal?.aborted ? undefined : options.api.onWithdrawal?.(model => {
    let dropped = false;
    for (const [key, entry] of results) {
      if (model && entry.build.manifest.model !== model) continue;
      if (!valid(entry, entry.build)) {
        results.delete(key);
        retry.delete(key);
        dropped = true;
      }
    }
    if (dropped) notify();
  });
  if (stop) options.signal?.addEventListener('abort', stop, { once: true });

  return {
    cancel,
    at(build, at) {
      const value = results.get(keyOf(build, at))?.value ?? null;
      return value && eligible(build, value.build.manifest.buildId) ? value : null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** The previous stars for `build` at `at` once read; otherwise starts the read (cancelling another place's). */
    get(build, at) {
      lruSet(builds, build.manifest.buildId, Promise.resolve(build), BUILDS);
      const key = keyOf(build, at), entry = results.get(key);
      if (entry) {
        if (valid(entry, build)) {
          if (!(retry.get(key)! <= now())) return entry.value ?? undefined;
        } else {
          results.delete(key);
          retry.delete(key);
        }
      }
      const before = eligibleIds(build), tag = eligibleKey(before);
      if ((request?.key === key && request.eligibleKey === tag) || !online()) return undefined;
      cancel();
      const controller = new AbortController();
      request = { key, eligibleKey: tag, controller };
      let failed = false;
      void read(build, at, controller.signal).catch(() => { failed = true; return null; }).then(result => {
        if (controller.signal.aborted) return;
        const accepted = result && eligible(build, result.build.manifest.buildId) ? result : null;
        if (result && !accepted) {
          results.delete(key);
          retry.delete(key);
        } else {
          const checked = new Set([...before].filter(id => eligible(build, id)));
          lruSet(results, key, { build, value: accepted, eligible: checked }, POINTS);
          if (failed) lruSet(retry, key, now() + RETRY_MS, POINTS); else retry.delete(key);
        }
        request = null;
        notify();
      });
      return undefined;
    }
  };
}
