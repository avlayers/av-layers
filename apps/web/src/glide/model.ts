/** The open glide and its verdict: calculated with @av/pilot from the state, the ground and the forecast. */
import { valueOf, type Airspace, type Along, type Reading } from '@av/feed';
import {
  arrivalVerdict,
  boxAround,
  glideCall,
  isLow,
  latLon,
  settle,
  openCall,
  WAITING,
  type Glide,
  type GlideCall,
  type GlideMap,
  type Pos,
  type Settled,
  type Verdict
} from '@av/pilot';
import { windAt, type Wind } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { knownZones, type KnownZones } from '../core/airspace.ts';
import { airCallAt, assess } from '../core/assessment.ts';
import { fullHour } from '../core/clock.ts';
import { countryOf, hourOver } from '../core/country.ts';
import { chosen, dataVersion, feed } from '../core/feed.ts';
import { hourAt } from '../core/forecast.ts';
import { callWithout, isOffline } from '../core/lack.ts';
import { limitsKey, limitsNow } from '../core/limits.ts';
import { glideWing, S } from '../core/state.ts';
import { glideGoal, isDragged, lineAt, lineTo, reachNow } from './search.ts';
import { AROUND, glideStart, reliefAround, type Start } from './start.ts';

export const lineTone = (line: Glide | null): Exclude<Verdict, 'unknown'> =>
  arrivalVerdict(line, glideWing(S).goalHeight);

/** The lowest place on the way has a mark if it is lower than this above the ground, m. */
const LOW_M = 250;
/** The marked place, with the verdict if it decides that of the glide. */
export function lowPlace(glide: Glide) {
  const { ok, lowest, arrivalHeight } = glide;
  if (!lowest || lowest.height >= Math.min(LOW_M, arrivalHeight)) return null;
  if (!ok && arrivalHeight >= glideWing(S).goalHeight) return { ...lowest, verdict: 'no' } as const;
  return { ...lowest, verdict: isLow(glide) ? 'care' : null } as const;
}

/** The verdict of the start: of the launch, and of the air if the start is in it. */
function startCall({ at, alt, ground, spot, isInAir }: Start, t: number): Settled {
  return settle([
    ...(spot ? [assess(spot, t).call] : []),
    ...(isInAir ? [airCallAt(at, ground, [alt, alt], t)] : []),
    ...(S.glide.still ? [openCall('still-air')] : [])
  ]);
}
/** The airspace over all the ground that is loaded. No path leaves it. */
const zonesAround = ({ at }: Start): KnownZones => knownZones(feed().airspace(boxAround(at, AROUND)));
let forecast: Reading<Along> | null = null;
/** The forecast between the start and a goal, as for a route. One end that is dragged passes many places, so it stays the same meanwhile. */
function airTo({ at }: Start, goal: Pos): Reading<Along> {
  if (!forecast || !isDragged()) forecast = feed().along([at, goal], chosen(), fullHour(S.t));
  return forecast;
}

interface Judged extends GlideCall<Airspace> {
  readonly goal: Pos | null;
  /** The best path to the goal at that time. */
  readonly line: Glide | null;
}
/** Without airspace on the way, or a reason at one place. */
const NOWHERE = { zone: null, metres: null };
/** The glide at a time. Without a goal it has the verdict of the start. Null while the start or its ground is loading. */
export function glideAt(t: number): Judged | null {
  const start = glideStart();
  const relief = start && valueOf(reliefAround(start.at));
  if (!start || !relief) return null;
  const goal = glideGoal();
  const ownCall = startCall(start, t);
  if (!goal) return { ...ownCall, ...NOWHERE, goal, line: null };
  const air = airTo(start, goal);
  const along = valueOf(air);
  if (!along) {
    const call = air.state === 'loading' ? WAITING : settle([ownCall, callWithout(!isOffline(air))]);
    return { ...call, ...NOWHERE, goal, line: lineTo(goal) };
  }
  const country = countryOf(relief, along);
  const input = {
    airAt: (at: Pos, minutes: number) => country.airAt(at, t + minutes / 60),
    goalHeight: glideWing(S).goalHeight,
    start: ownCall,
    ...zonesAround(start)
  };
  const line = lineAt(goal, t, along);
  const call = glideCall(line, input, limitsNow());
  return { ...call, ...(country.isLoading() && WAITING), goal, line };
}
/** What a glide depends on, apart from the time and the data. */
export function glideKey(): string {
  const start = glideStart();
  const { still } = S.glide;
  const { ratio, speed, sink, goalHeight } = glideWing(S);
  const ends = [start?.at, start?.alt, start?.isInAir, glideGoal(), goalHeight];
  return [...ends, still, ratio, speed, sink, limitsKey(), S.model].join('|');
}

/** The wind on the path of a glide; null in still air, or if it is not known. */
export function windOnPath(
  { start, goal }: Pick<GlideNow, 'start' | 'goal'>,
  step: Glide['steps'][number]
): Wind | null {
  const along = goal && !S.glide.still ? valueOf(airTo(start, goal)) : null;
  const hour = along && hourOver(along, step.at, S.t + step.minutes / 60);
  return hour ? windAt(hour, step.z) : null;
}

export interface GlideNow extends Judged, KnownZones {
  readonly start: Start;
  /** The range at this time. */
  readonly map: GlideMap;
  /** Wind at the start, m/s. Null if it is not known. */
  readonly wind: number | null;
}
const opened = new Cache<string, Judged>(4);
/** The open glide at the open time. */
export function glideNow(): GlideNow | null {
  const start = glideStart();
  const map = reachNow();
  const glide = opened.of([glideKey(), S.t, isDragged()].join('|'), () => glideAt(S.t), [dataVersion(), map]);
  if (!start || !map || !glide) return null;
  const hour = hourAt(latLon(start.at), S.t);
  const wind = S.glide.still ? 0 : ((hour && windAt(hour, start.alt)?.speed) ?? null);
  return { ...glide, ...zonesAround(start), start, map, wind };
}
