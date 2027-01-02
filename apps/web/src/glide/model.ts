/** The open glide and its verdict: calculated with @av/pilot from the state, the ground and the forecast. */
import { valueOf, type Airspace, type Along, type Reading } from '@av/feed';
import {
  arrivalVerdict,
  BEYOND,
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
import { windAt, type Wind } from '@av/air';
import { Cache } from '@av/air/cache';
import {
  airCallAt,
  assess,
  alongPath,
  callWithout,
  countryOf,
  dataVersion,
  feed,
  glideWing,
  hourAt,
  hourOver,
  isOffline,
  knownZones,
  limitsKey,
  limitsNow,
  S,
  type KnownZones
} from '@av/state';
import { glideGoal, isBeyond, isDragged, lineAt, lineTo, reachNow } from './search.ts';
import { glideStart, radiusOf, reliefAround, type Start } from './start.ts';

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
    ...(S.glide.isWindless ? [openCall('still-air')] : [])
  ]);
}
/** The airspace over all the ground that is loaded. No path leaves it. */
const zonesAround = ({ at }: Start): KnownZones => knownZones(feed().airspace(boxAround(at, radiusOf(at))));
/** During a drag, keep the old path loading without requesting every pointer position. */
let path: readonly Pos[] | undefined;
function airTo({ at }: Start, goal: Pos): Reading<Along> {
  if (!path || (!isDragged() && (path[0] !== at || path[1] !== goal))) path = [at, goal];
  return alongPath(path, S.t);
}

interface Judged extends GlideCall<Airspace> {
  readonly goal: Pos | null;
  /** The best path to the goal at that time. */
  readonly line: Glide | null;
}
const opened = new Cache<string, Judged>(4);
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
  if (isBeyond(goal)) return { ...settle([ownCall, BEYOND]), ...NOWHERE, goal, line: null };
  const air = airTo(start, goal);
  const along = valueOf(air);
  if (!along) {
    const call = air.state === 'loading' ? WAITING : settle([ownCall, callWithout(!isOffline(air))]);
    return { ...call, ...NOWHERE, goal, line: lineTo(goal) };
  }
  if (isBeyond(goal, { t, air: along })) return { ...settle([ownCall, BEYOND]), ...NOWHERE, goal, line: null };
  const zones = zonesAround(start);
  const goalHeight = glideWing(S).goalHeight;
  const limits = limitsNow();
  const judge = (): Judged => {
    const line = lineAt(goal, t, along);
    const country = countryOf(relief, along);
    const input = {
      airAt: (at: Pos, minutes: number) => country.airAt(at, t + minutes / 60),
      goalHeight,
      start: ownCall,
      ...zones
    };
    const call = glideCall(line, input, limits);
    return { ...call, ...(country.isLoading() && WAITING), goal, line };
  };
  // The time bar already keeps the other starts.
  if (t !== S.t) return judge();
  return opened.of([glideKey(start, goal), t, isDragged(), S.scrub].join('|'), judge, [dataVersion(), relief]);
}
/** What a glide depends on, apart from the time and the data. */
export function glideKey(start = glideStart(), goal = glideGoal()): string {
  const { isWindless } = S.glide;
  const { ratio, speed, sink, goalHeight } = glideWing(S);
  const spot = start?.spot;
  const checks = spot && [spot.closed, spot.sectors, spot.faces, spot.flat, spot.guessed, spot.aloft];
  const ends = [start?.at, start?.alt, start?.isInAir, checks, goal, goalHeight];
  return [...ends, isWindless, ratio, speed, sink, limitsKey(), S.model].join('|');
}

/** The wind on the path of a glide; null in still air, or if it is not known. */
export function windOnPath(
  { start, goal }: Pick<GlideNow, 'start' | 'goal'>,
  step: Glide['steps'][number]
): Wind | null {
  const along = goal && !S.glide.isWindless ? valueOf(airTo(start, goal)) : null;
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
/** The open glide at the open time. */
export function glideNow(): GlideNow | null {
  const start = glideStart();
  const map = reachNow();
  const glide = glideAt(S.t);
  if (!start || !map || !glide) return null;
  const hour = hourAt(latLon(start.at), S.t);
  const wind = S.glide.isWindless ? 0 : ((hour && windAt(hour, start.alt)?.speed) ?? null);
  return { ...glide, ...zonesAround(start), start, map, wind };
}
