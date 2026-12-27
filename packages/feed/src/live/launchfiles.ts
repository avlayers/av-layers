/**
 * Forecasts of launches from the launch files. One answer has the values at all launches of a zoom 8 tile, with all hours of a run, but of the air
 * above them only the wind at one height. That is enough for a mark, and for a row of a list on a day without low cloud, but not for the page of a
 * launch.
 */
import { launchTileHours, type PointFrame } from '@av/client';
import { launchTileAt, type LaunchTile } from '@av/contracts/launch-file';
import type { LatLon } from '@av/pilot';
import { isCeiling, type Hour } from '@av/sky';
import { perObject } from '@av/sky/cache';
import { vector } from '@av/sky/math';
import type { Clock } from '../clock.ts';
import type { Choice, Week } from '../feed.ts';
import { mapReading, ready, valueOf, type Reading } from '../reading.ts';
import { shareOf, valueIn } from './air.ts';
import type { DayFrames, DayOf } from './days.ts';
import type { PlacesAt } from './placehours.ts';
import type { RequestCache } from './requests.ts';
import { runsWith, type LiveRun, type Runs } from './runs/index.ts';
import type { ForecastClient } from './server.ts';
import { createWeeks, type Weeks } from './weeks.ts';

/**
 * Height of the only wind aloft above the ground of the model, and heights that have the same one, because a launch can be far above the ground of
 * a coarse model, m.
 */
const ALOFT_M = [750, 2000, 3250] as const;
/** Greatest number of cached tiles, and of simultaneous requests. A tile of the Alps has about 200 kB. */
const MAX = 16;
const AT_ONCE = 4;
/** Greatest number of tiles for the marks of a map. More of them are larger than the tiles of the map for some hours. */
const MOST_TILES = 6;
/** Least number of launches of a list in a tile. For fewer their whole forecasts are smaller than the file. */
const LEAST_LAUNCHES = 4;

/** Index of each launch by its position in 1e-5 degrees. */
const launchesIn = perObject(({ latE5, lonE5 }: LaunchTile): ReadonlyMap<string, number> => {
  const found = new Map<string, number>();
  latE5.forEach((lat, i) => found.set(`${lat},${lonE5[i]}`, i));
  return found;
});
const indexIn = (tile: LaunchTile, { lat, lon }: LatLon): number | undefined =>
  launchesIn(tile).get(`${Math.round(lat * 1e5)},${Math.round(lon * 1e5)}`);

type LaunchHour = ReturnType<typeof launchTileHours>[number];
/** A frame with the wind aloft as its only air. */
function withAir({ frame, aloft }: LaunchHour, ground: number): PointFrame {
  if (Number.isNaN(ground)) return frame;
  const [uWindMps, vWindMps] = aloft ? vector({ speed: aloft.mps, from: aloft.fromDeg }) : [null, null];
  const unknown = { pressureHpa: null, temperatureC: null, dewPointC: null, omegaPaS: null };
  const levels = ALOFT_M.map(up => ({ ...unknown, heightM: ground + up, uWindMps, vWindMps }));
  const profile = { status: 'valid', modelTerrainM: ground, surfacePressureHpa: null, levels };
  return { ...frame, profile } as PointFrame;
}

/** A closed layer of low cloud. Its height decides the verdict of a launch, and the file does not have it. */
function hasLowCloud(frame: PointFrame | undefined): boolean {
  const cover = frame ? valueIn(frame, 'cloud-cover-low') : null;
  return cover !== null && isCeiling(shareOf(cover));
}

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
  const tileFor = ({ build }: LiveRun, place: LatLon, repeat: () => unknown): Reading<LaunchTile | null> => {
    const { x, y } = launchTileAt(place.lat, place.lon);
    return requests.read<LaunchTile | null>(
      'launch-file',
      `${build.manifest.buildId}|${x}|${y}`,
      signal => api.launchTile(build, x, y, signal),
      { max: MAX, atOnce: AT_ONCE, repeat }
    );
  };
  /** All frames of each launch of a tile that has been asked for. */
  const made = perObject((_: LaunchTile) => new Map<number, DayFrames>());
  function framesOf(tile: LaunchTile, i: number, { build }: LiveRun): DayFrames {
    const known = made(tile).get(i);
    if (known) return known;
    const ground = tile.groundM[i]!;
    const frames = new Map(launchTileHours(tile, i, build).map(hour => [hour.frame.id, withAir(hour, ground)]));
    made(tile).set(i, frames);
    return frames;
  }
  const framesIn = (tile: LaunchTile | null, run: LiveRun, place: LatLon): DayFrames | null => {
    const i = tile ? indexIn(tile, place) : undefined;
    return i === undefined ? null : framesOf(tile!, i, run);
  };
  /**
   * The frames of a file, or those of `otherwise` if the run has no file yet, if its file failed to load, or if that does not have the launch or
   * not enough for the day.
   */
  const daysWith =
    (otherwise: DayOf, isEnough: (frames: DayFrames, ids: readonly string[]) => boolean = () => true): DayOf =>
    (run, place, ids, repeat) => {
      const tile = tileFor(run, place, repeat);
      if (tile.state === 'loading') return tile;
      const frames = framesIn(valueOf(tile) ?? null, run, place);
      return frames && isEnough(frames, ids) ? ready(frames) : otherwise(run, place, ids, repeat);
    };
  const weeksWith = (dayOf: DayOf): Weeks => createWeeks({ requests, runs, dayOf, clockOf });
  /* a wide map has too many launches for whole forecasts: hours of a run without a file stay unknown */
  const forMarks = weeksWith(daysWith(() => ready(NO_FRAMES)));
  const forLists = weeksWith(daysWith(wholeDay, (frames, ids) => !ids.some(id => hasLowCloud(frames.get(id)))));
  return {
    /** One hour at many launches; null for those that are not in the file of their run, and for all of them if they are in many tiles. */
    hoursAt({ places, ms, choice, repeat }: PlacesAt): readonly (HourThere | null)[] {
      if (new Set(places.map(tileAt)).size > MOST_TILES) return places.map(() => null);
      return places.map(place => {
        const chain = runs.chain(place, choice);
        if (chain.state !== 'ready') return chain;
        const [first] = runsWith(chain.value, ms, clockOf(place));
        const tile = first && tileFor(first.run, place, repeat);
        if (!tile || (tile.state !== 'loading' && !framesIn(valueOf(tile) ?? null, first.run, place))) return null;
        return mapReading(forMarks.day(place, choice, ms), week => week.at(ms));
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
