/** New air arriving at the ground: the wind turns and the temperature falls out of step with the day. */
import { at } from '../air.ts';
import type { Hour } from '../hour.ts';
import { clamp, isNum, polar, turn } from '../math.ts';
import { windAt, type Air } from '../read/index.ts';
import { isStormy, RULES as R } from '../rules.ts';
import type { Thing } from './model.ts';

type Arrival = 'front' | 'outflow' | 'breeze';
interface Wind {
  readonly u: number;
  readonly v: number;
  readonly speed: number;
  readonly from: number;
}
const windOf = ({ u, v }: Hour): Wind | null => (isNum(u) && isNum(v) ? { u, v, ...polar(u, v) } : null);
/** One wind became another: it turned, or it jumped. */
const isShift = (was: Wind, now: Wind): boolean =>
  (turn(was.from, now.from) >= R.turn && Math.min(was.speed, now.speed) >= R.turnWind) ||
  Math.hypot(now.u - was.u, now.v - was.v) >= R.turnJump;

/** The new air ends where the wind changed less than this, m/s, or this far over the ground, m. */
const NEW_AIR = { change: 2.5, deepest: 3000 };
/** How deep the new air is: up to where the wind has not changed yet. */
function depthOf(before: Hour, { ground, levels }: Hour): number {
  let top = ground;
  for (const { z, u, v } of levels) {
    const old = windAt(before, z);
    if (z > ground + NEW_AIR.deepest || !old || !isNum(u) || !isNum(v)) break;
    if (Math.hypot(u - old.u, v - old.v) < NEW_AIR.change) break;
    top = z;
  }
  return top;
}
/** The day itself warms and cools the air by no more than this in an hour, °C. */
const USUAL = { cools: -0.8, warms: 1.5 };
/** Degrees it got colder than the day itself makes it, going by the hour before. */
function coolingOf(earlier: Hour | undefined, before: Hour, now: Hour, next: Hour): number {
  if (!isNum(before.temp) || !isNum(now.temp)) return 0;
  const usual = isNum(earlier?.temp) ? clamp(before.temp - earlier.temp, USUAL.cools, USUAL.warms) : 0;
  return before.temp + usual - Math.min(now.temp, next.temp ?? now.temp);
}
/** High up is this far over the ground, m; the change is there with this much colder air, °C, or a wind that turned this far and blows this hard, m/s. */
const ALOFT = { height: 1500, colder: 1, turn: 35, wind: 5 };
/** The change reaches high up: colder there, or a new wind. */
function isAloft(before: Hour, now: Hour): boolean {
  const high = now.ground + ALOFT.height;
  const [wasTemp, nowTemp] = [at(before.levels, 'temp', high), at(now.levels, 'temp', high)];
  const [was, is] = [windAt(before, high), windAt(now, high)];
  const isColder = isNum(wasTemp) && isNum(nowTemp) && wasTemp - nowTemp >= ALOFT.colder;
  return isColder || (!!was && !!is && turn(was.from, is.from) >= ALOFT.turn && is.speed >= ALOFT.wind);
}
/** The new air is still there while the wind has turned back less than this, and it is this much colder than before, °C. */
const STAYS = { turn: 45, colder: 2 };
/** A front stays; air blown out of a storm does not. */
function stays(before: Hour, wind: Wind, later: Hour): boolean {
  const then = windOf(later);
  if (!then || turn(then.from, wind.from) >= STAYS.turn) return false;
  return !isNum(later.temp) || !isNum(before.temp) || later.temp < before.temp - STAYS.colder;
}

interface Change {
  readonly cooler: number;
  readonly depth: number;
  readonly aloft: boolean;
  readonly stormy: boolean;
  readonly stays: boolean;
}
/** A front cools the air by this much; the wind off a sea or a lake by this much, and it is no deeper than this, °C and m. */
const FRONT = { cooler: 0.5 };
const BREEZE = { cooler: 1, deepest: 1400 };
function nameOf(change: Change): Arrival | null {
  if (change.aloft && change.cooler >= FRONT.cooler && (change.stays || !change.stormy)) return 'front';
  if (change.stormy) return 'outflow';
  return change.cooler >= BREEZE.cooler && change.depth < BREEZE.deepest ? 'breeze' : null;
}

/** Two forecasts farther apart than this say nothing about a change, and the same kind of air does not arrive twice within this time, h. */
const APART = { most: 1.5, again: 4 };
/** Heights of the picture over the ground: a front at least this high, other air between these two, m. */
const HEIGHT = { front: 1800, least: 250, most: 1100 };

export function arrivals(airs: readonly Air[]): Thing[] {
  const found: Thing[] = [];
  for (let i = 1; i < airs.length; i++) {
    const before = airs[i - 1].hour;
    const now = airs[i].hour;
    const [was, is] = [windOf(before), windOf(now)];
    if (!was || !is || now.hour - before.hour > APART.most || !isShift(was, is)) continue;
    const top = depthOf(before, now);
    const cooler = coolingOf(airs[i - 2]?.hour, before, now, airs[i + 1]?.hour ?? now);
    const kind = nameOf({
      cooler,
      depth: top - now.ground,
      aloft: isAloft(before, now),
      stormy: airs.slice(Math.max(0, i - 2), i + 1).some(({ storm }) => isStormy(storm)),
      stays: stays(before, is, (airs[i + 3] ?? airs.at(-1)!).hour)
    });
    if (!kind || found.some(thing => thing.kind === kind && now.hour - thing.hours[0] < APART.again)) continue;
    const wetter = isNum(now.dew) && isNum(before.dew) ? now.dew - before.dew : 0;
    found.push({
      kind,
      hours: [(before.hour + now.hour) / 2],
      lo: [now.ground],
      hi: [
        kind === 'front'
          ? Math.max(top, now.ground + HEIGHT.front)
          : clamp(top, now.ground + HEIGHT.least, now.ground + HEIGHT.most)
      ],
      k: [is.speed],
      fact: { was: was.from, now: is.from, wasSpeed: was.speed, speed: is.speed, cooler, wetter }
    });
  }
  return found;
}
