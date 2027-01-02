/**
 * Forecasts of launches from the launch files. One answer has the values at all launches of a zoom 8 tile, with all hours of a run, but of the air
 * above them only the wind at one height. That is enough for a mark, and for a row of a list on a day without cloud that can be low, but not for
 * the page of a launch.
 */
import { launchTileIndex, launchTileRow, type LaunchHour, type PointFrame } from '@av/client';
import { LAUNCH_FILE_WIND_AGL_M, launchTileAt, type LaunchTile } from '@av/contracts/launch-file';
import type { LatLon } from '@av/pilot';
import { isCeiling, type Hour } from '@av/air';
import { Cache, perObject } from '@av/air/cache';
import { MINUTE_MS, vector } from '@av/air/math';
import type { Clock } from '../clock.ts';
import type { Choice, Week } from '../feed.ts';
import { ready, valueOf, type Blank, type Reading } from '../reading.ts';
import { shareOf, valueIn, withFlags } from './air.ts';
import type { DayFrames, DayOf } from './days.ts';
import type { PlacesAt } from './placehours.ts';
import { demandFor } from './point.ts';
import type { RequestCache } from './requests.ts';
import { runsWith, type LiveRun, type Runs } from './runs/index.ts';
import type { ForecastClient } from './server.ts';
import { createWeeks, type Weeks } from './weeks.ts';

/** Greatest number of cached tiles, and of simultaneous requests. A tile of the Alps has about 200 kB. */
const MAX = 16;
const AT_ONCE = 4;
/** Greatest number of tiles for the marks of a map. More of them are larger than the tiles of the map for some hours. */
const MOST_TILES = 6;
/** Least number of launches of a list in a tile. For fewer their whole forecasts are smaller than the file. */
const LEAST_LAUNCHES = 4;
/** Greatest number of fully decoded rows kept per tile (`Cache` holds at most twice as many). */
const MAX_FULL_ROWS = 24;
/** Greatest number of decoded frames kept per mark row (`Cache` holds at most twice as many). */
const MAX_MARK_FRAMES = 8;

const restKey = (rest: Blank | null): string => (rest ? `${rest.why}|${rest.gap ?? ''}` : '');

/** Per-tile decoded rows: bounded mark frames for every viewed launch, and at most `MAX_FULL_ROWS` full rows for lists. */
function createTileRows() {
  const made = perObject((tile: LaunchTile) => ({
    ids: new Map(tile.frames.map((id, k) => [id, k])),
    marks: new Map<number, ReturnType<typeof markReaderOf>>(),
    full: new Cache<number, ReturnType<typeof fullReaderOf>>(MAX_FULL_ROWS)
  }));
  function markReaderOf(tile: LaunchTile, i: number, { build }: LiveRun) {
    const { ids, full } = made(tile);
    const frames = new Cache<string, PointFrame>(MAX_MARK_FRAMES);
    const read = launchTileRow(tile, i, build);
    const get = (id: string) => {
      const known = frames.get(id);
      if (known) return known;
      const fromFull = full.get(i)?.frames.get(id);
      if (fromFull) return frames.put(id, fromFull);
      const k = ids.get(id);
      if (k === undefined) return undefined;
      return frames.put(id, withAir(read(k), tile.groundM[i]!));
    };
    return { frames, get, has: (id: string) => ids.has(id) };
  }
  function fullReaderOf(tile: LaunchTile, i: number, { build }: LiveRun) {
    const { ids, marks } = made(tile);
    const frames = new Map<string, PointFrame>();
    const readings = new Map<string, Reading<DayFrames>>();
    const read = launchTileRow(tile, i, build);
    const get = (id: string) => {
      const known = frames.get(id);
      if (known) return known;
      const fromMark = marks.get(i)?.frames.get(id);
      if (fromMark) {
        frames.set(id, fromMark);
        return fromMark;
      }
      const k = ids.get(id);
      if (k === undefined) return undefined;
      const frame = withAir(read(k), tile.groundM[i]!);
      frames.set(id, frame);
      return frame;
    };
    const reading = (rest: Blank | null): Reading<DayFrames> => {
      const key = restKey(rest);
      let known = readings.get(key);
      if (!known) {
        known = ready(frames, rest);
        readings.set(key, known);
      }
      return known;
    };
    return { frames, get, reading };
  }
  return {
    markRow(tile: LaunchTile, i: number, run: LiveRun) {
      const { marks } = made(tile);
      let row = marks.get(i);
      if (!row) {
        row = markReaderOf(tile, i, run);
        marks.set(i, row);
      }
      return row;
    },
    fullRow: (tile: LaunchTile, i: number, run: LiveRun) => made(tile).full.of(i, () => fullReaderOf(tile, i, run))
  };
}

/** A frame with its cloud flags, the model ground and, where available, the launch file's single wind aloft at its published height. */
function withAir({ frame: served, aloft }: LaunchHour, ground: number): PointFrame {
  const frame = withFlags(served);
  if (!Number.isFinite(ground)) return frame;
  const levels = [];
  if (aloft && Number.isFinite(aloft.mps) && Number.isFinite(aloft.fromDeg)) {
    const [uWindMps, vWindMps] = vector({ speed: aloft.mps, from: aloft.fromDeg });
    levels.push({
      heightM: ground + LAUNCH_FILE_WIND_AGL_M,
      uWindMps,
      vWindMps,
      pressureHpa: null,
      temperatureC: null,
      dewPointC: null,
      omegaPaS: null
    });
  }
  const profile = { status: 'valid', modelTerrainM: ground, surfacePressureHpa: null, levels };
  return { ...frame, profile } as PointFrame;
}

/** Spreading cumulus, a closed layer of low cloud, or no low cover: only the whole forecast gives a verdict. */
function needsWhole(frame: PointFrame | undefined): boolean {
  if (!frame) return false;
  const cover = valueIn(frame, 'cloud-cover-low');
  return frame.derived?.overdeveloped === true || cover === null || isCeiling(shareOf(cover));
}
const hasLowCover = ({ build }: LiveRun): boolean => build.manifest.layers.includes('cloud-cover-low');

const NO_FRAMES: DayFrames = new Map();
type HourThere = Reading<Hour | null | undefined>;
interface Sources {
  readonly api: Pick<ForecastClient, 'launchTile'>;
  readonly requests: RequestCache;
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
  /** The whole forecast of a place, and a day of it from one run. */
  readonly weeks: Pick<Weeks, 'week'>;
  readonly wholeDay: DayOf;
}
const tileAt = ({ lat, lon }: LatLon): string => {
  const { x, y } = launchTileAt(lat, lon);
  return `${x}|${y}`;
};
export function createLaunchFiles({ api, requests, runs, clockOf, weeks, wholeDay }: Sources) {
  const tileFor = ({ build }: LiveRun, place: LatLon, repeat: () => unknown) => {
    const { x, y } = launchTileAt(place.lat, place.lon);
    return requests.read<LaunchTile | null | undefined>(
      'launch-file',
      `${build.manifest.buildId}|${x}|${y}`,
      (signal, _publish, _before, visible, onPromote) =>
        api.launchTile(build, x, y, signal, demandFor(visible(), onPromote)),
      /* The server caches an absent file for a minute (tile-file.ts, ABSENT_MS). */
      { max: MAX, atOnce: AT_ONCE, repeat, refreshPendingAfter: MINUTE_MS }
    );
  };
  const { markRow, fullRow } = createTileRows();
  /** Marks read a pair of frames. Lists open the week, with a whole forecast on days with cloud that can be low. */
  const daysWith =
    (fallback?: DayOf): DayOf =>
    (run, place, ids, repeat) => {
      if (!hasLowCover(run)) return fallback ? fallback(run, place, ids, repeat, false) : ready(NO_FRAMES);
      const answer = tileFor(run, place, repeat);
      if (answer.state === 'loading') return answer;
      const tile = valueOf(answer);
      const i = tile && launchTileIndex(tile, place, 'last');
      /* Keep point days while checking again, but wait for the file before starting new ones. */
      const refreshing = answer.state === 'ready' && answer.rest?.state === 'loading';
      if (tile && i != null) {
        if (!fallback) return ready(markRow(tile, i, run));
        const row = fullRow(tile, i, run);
        const whole = ids.some(id => needsWhole(row.get(id))) ? fallback(run, place, ids, repeat, refreshing) : null;
        if (whole && whole.state !== 'blank') return whole;
        /* Cached weeks keep only decoded frames, so tiles can be evicted. */
        if (row.frames.size < tile.frames.length) tile.frames.forEach(row.get);
        /* without the whole forecast the file still warns; a coarser run might not */
        return row.reading(whole);
      }
      return fallback ? fallback(run, place, ids, repeat, refreshing) : ready(NO_FRAMES);
    };
  const weeksWith = (dayOf: DayOf): Weeks => createWeeks({ requests, runs, dayOf, clockOf });
  /* a wide map has too many launches for whole forecasts: hours of a run without a file stay unknown */
  const forMarks = weeksWith(daysWith());
  const forLists = weeksWith(daysWith(wholeDay));
  return {
    /** One hour at many launches; null for those that are not in the file of their run, and for all of them if they are in many tiles. */
    hoursAt({ places, ms, choice, repeat }: PlacesAt): readonly (HourThere | null)[] {
      if (new Set(places.map(tileAt)).size > MOST_TILES) return places.map(() => null);
      return places.map(place => {
        const chain = runs.chain(place, choice);
        if (chain.state !== 'ready') return chain;
        const [first] = runsWith(chain.value, ms, clockOf(place));
        if (!first || !hasLowCover(first.run)) return null;
        const tile = tileFor(first.run, place, repeat);
        if (tile.state === 'blank') return null;
        if (tile.state === 'ready' && (!tile.value || launchTileIndex(tile.value, place, 'last') === undefined))
          return null;
        return forMarks.hour(place, choice, ms);
      });
    },
    /** The week of a launch in a list with others: its whole forecast if few of them are in the same tile. */
    week(place: LatLon, among: readonly LatLon[], choice: Choice, first?: number): Reading<Week> {
      const own = tileAt(place);
      const isWorth = among.filter(other => tileAt(other) === own).length >= LEAST_LAUNCHES;
      return (isWorth ? forLists : weeks).week(place, choice, first);
    }
  };
}
export type LaunchFiles = ReturnType<typeof createLaunchFiles>;
