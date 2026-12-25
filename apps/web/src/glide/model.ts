/** The open glide: calculates it with @av/pilot from the state, the ground and the forecast, and caches the result. */
import { valueOf, type Airspace } from '@av/feed';
import {
  arrivalVerdict,
  distance,
  glideCall,
  glideMap,
  glideTo,
  latLon,
  NO_CALL,
  REASONS,
  settle,
  squareAround,
  WAITING,
  windOnLanding,
  windOver,
  zoneOnWay,
  type Glide,
  type GlideMap,
  type Pos,
  type Settled,
  type Verdict,
  type WindAt
} from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { minBy, vector } from '@av/sky/math';
import { knownZones, type KnownZones } from '../core/airspace.ts';
import { airCallAt, assess } from '../core/assessment.ts';
import { dataVersion, feed } from '../core/feed.ts';
import { hourAt } from '../core/forecast.ts';
import { limitsNow } from '../core/limits.ts';
import { glideWing, S } from '../core/state.ts';
import { fieldsAround, glideStart, ownLanding, reliefAround, type Start } from './start.ts';

/* ---- wind ---- */
const STILL_AIR = [0, 0] as const;
const still: WindAt = () => STILL_AIR;
/** Height of a level with one wind, m. */
const LEVEL = 25;
const winds = new WeakMap<Hour, WindAt>();
/** The wind over the start, used for the whole glide. One function per hour, so results can be cached by it. */
function windIn(hour: Hour): WindAt {
  const held = winds.get(hour);
  if (held) return held;
  const levels = new Map<number, readonly [east: number, north: number]>();
  const made: WindAt = (_east, _north, z) => {
    const level = Math.round(z / LEVEL);
    const known = levels.get(level);
    if (known) return known;
    const wind = windOver(hour, level * LEVEL);
    const windVector = wind ? vector(wind) : STILL_AIR;
    levels.set(level, windVector);
    return windVector;
  };
  winds.set(hour, made);
  return made;
}
/** Null if the wind is not known at the start or at the ground, undefined while it is loading. */
export function windOn({ at, alt }: Pick<Start, 'at' | 'alt'>, t: number): WindAt | null | undefined {
  if (S.glide.still) return still;
  const hour = hourAt(latLon(at), t);
  if (!hour) return hour;
  return [alt, hour.ground].every(z => windOver(hour, z)) ? windIn(hour) : null;
}

/* ---- reach and path ---- */
let isDragged = false;
export const setDragged = (is: boolean): void => {
  isDragged = is;
};
/** While the start or the time is dragged a coarser grid is used. */
const isRough = (): boolean => isDragged || S.scrub;
const maps = new Cache<string, GlideMap>(15);
/** Null while the ground is loading. */
export function reachNow(): GlideMap | null {
  const start = glideStart();
  if (!start) return null;
  const { at, alt } = start;
  const wing = glideWing(S);
  const { ratio, speed, sink } = wing;
  const { goalHeight } = S.glide;
  const rough = isRough();
  const way = [...at.map(v => v.toFixed(1)), Math.round(alt), S.glide.still ? 'still' : S.t, goalHeight, rough];
  const key = [...way, ratio, speed.toFixed(2), sink, S.model, dataVersion()].join();
  return maps.of(key, () => {
    const relief = valueOf(reliefAround(at));
    const wind = windOn(start, S.t) ?? still;
    return relief && glideMap(relief, at, { alt, wing, wind, goalHeight }, rough);
  });
}
/** Holds the paths to all landing fields in reach. */
const lines = new Cache<string, Glide>(200);
/** The best path to a goal; null if it is outside of the grid. */
export const lineTo = (map: GlideMap, goal: Pos): Glide | null =>
  lines.of(goal.map(v => v.toFixed(1)).join(), () => glideTo(map, goal), [map]);
export const lineTone = (line: Glide | null): Exclude<Verdict, 'unknown'> => arrivalVerdict(line, S.glide.goalHeight);

/** The lowest place on the way has a mark if it is lower than this above the ground, m. */
const LOW_M = 250;
/** The marked place. It is a no if the glide fails there, and a care if it is lower than the height wanted at the goal. */
export function lowPlace({ ok, lowest, arrivalHeight }: Glide) {
  if (!lowest || lowest.height >= Math.min(LOW_M, arrivalHeight)) return null;
  const { goalHeight } = S.glide;
  if (!ok && arrivalHeight >= goalHeight) return { ...lowest, verdict: 'no' } as const;
  return { ...lowest, verdict: lowest.height < goalHeight ? 'care' : null } as const;
}

/** A place this close to the start is not a goal, m. */
const AT_START_M = 100;
/** The goal: the tapped place, else the landing of the launch, else the field with the greatest arrival height. */
export function glideGoal(): Pos | null {
  const start = glideStart();
  const candidates = [S.glide.goal, start && ownLanding(start)];
  const goal = candidates.find(at => at && (!start || distance(at, start.at) > AT_START_M));
  if (goal) return goal;
  const map = reachNow();
  if (!map) return null;
  const fields = (valueOf(fieldsAround()) ?? []).flatMap(({ at }) => {
    const line = lineTo(map, at);
    return line?.ok ? [{ at, height: line.arrivalHeight }] : [];
  });
  return minBy(fields, ({ height }) => -height)?.at ?? null;
}

/* ---- verdict ---- */
/** The verdict of the launch or, for a start in the air, of the air there. */
export const startCall = ({ at, alt, spot }: Start, t: number): Settled =>
  spot ? assess(spot, t).call : airCallAt(at, alt, t);
const zonesAround = ({ at, side, cell }: GlideMap) => knownZones(feed().airspace(squareAround(at, side * cell)));
/** Wind over the ground at a goal, m/s. */
function windAtGoal(goal: Pos, { relief }: GlideMap, t: number): number | null {
  const hour = hourAt(latLon(goal), t);
  const ground = relief.at(...goal);
  return hour && ground !== null ? (windOnLanding(hour, ground)?.speed ?? null) : null;
}
interface Judged {
  /** Airspace on the path. */
  readonly zone: Airspace | null;
  readonly call: Settled;
}
interface Flown extends KnownZones {
  readonly start: Start;
  readonly map: GlideMap;
}
/** The verdict of a path to a goal at a time. Without a known wind there is none, unless the start is a no. */
export function judgeLine(line: Glide | null, goal: Pos, t: number, { start, map, zones, hasAllZones }: Flown): Judged {
  const zone = line?.ok ? zoneOnWay(line, zones) : null;
  const ownCall = startCall(start, t);
  const wind = windOn(start, t);
  if (!wind) return { zone, call: wind === null ? settle([ownCall, NO_CALL]) : WAITING };
  const input = {
    goalHeight: S.glide.goalHeight,
    zone: zone ?? (hasAllZones ? null : undefined),
    landingWind: windAtGoal(goal, map, t),
    start: ownCall
  };
  return { zone, call: glideCall(line, input, limitsNow()) };
}
export interface GlideNow extends Settled, Flown {
  readonly goal: Pos | null;
  readonly line: Glide | null;
  readonly zone: Airspace | null;
  /** Wind at the start, m/s. Null if it is not known. */
  readonly wind: number | null;
}
/** The open glide and its verdict. Without a goal it is the verdict of the start. */
export function glideNow(): GlideNow | null {
  const start = glideStart();
  const map = reachNow();
  if (!start || !map) return null;
  const goal = glideGoal();
  const line = goal && lineTo(map, goal);
  const flown = { ...zonesAround(map), start, map };
  const flow = windOn(start, S.t) ?? null;
  const wind = flow && Math.hypot(...flow(0, 0, start.alt));
  const { zone, call } = goal ? judgeLine(line, goal, S.t, flown) : { zone: null, call: startCall(start, S.t) };
  return { ...call, ...flown, goal, line, zone, wind };
}
/** The reason of the verdict, with the name of the airspace if that is the reason. */
export function glideReason({ reason, zone }: Pick<GlideNow, 'reason' | 'zone'>): string {
  if (zone && reason === 'airspace') return `Through ${zone.name}`;
  return reason ? REASONS[reason].name : '';
}
