/** New air at the ground: the wind changes, or the temperature falls more than the time of day explains. */
import { at } from '../air.ts';
import type { Hour } from '../hour.ts';
import { angleBetween, clamp, isNum, polar } from '../math.ts';
import { windAt, type Air } from '../read/index.ts';
import { isStormy, RULES as R } from '../rules.ts';
import type { Feature } from './model.ts';

type Arrival = 'front' | 'outflow' | 'breeze';
interface Wind {
  readonly u: number;
  readonly v: number;
  readonly speed: number;
  readonly from: number;
}
const windOf = ({ u, v }: Hour): Wind | null => (isNum(u) && isNum(v) ? { u, v, ...polar(u, v) } : null);
/** The wind has changed: another direction, or a jump in speed. */
const isShift = (was: Wind, now: Wind): boolean =>
  (angleBetween(was.from, now.from) >= R.turn && Math.min(was.speed, now.speed) >= R.turnWind) ||
  Math.hypot(now.u - was.u, now.v - was.v) >= R.turnJump;

/** The new air ends where the wind has changed by less than this, m/s, or at this height above the ground, m. */
const NEW_AIR = { change: 2.5, deepest: 3000 };
/** Depth of the new air: up to the height at which the wind has not changed yet. */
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
/** Greatest change in temperature per hour from the time of day alone, °C. */
const USUAL = { cools: -0.8, warms: 1.5 };
/** Cooling beyond that of the time of day, compared with the hour before, °C. */
function coolingOf(earlier: Hour | undefined, before: Hour, now: Hour, next: Hour): number {
  if (!isNum(before.temp) || !isNum(now.temp)) return 0;
  const usual = isNum(earlier?.temp) ? clamp(before.temp - earlier.temp, USUAL.cools, USUAL.warms) : 0;
  return before.temp + usual - Math.min(now.temp, next.temp ?? now.temp);
}
/** The change is deep if at this height above the ground, m, the air is this much colder, °C, or the wind has turned by this much and is this strong, m/s. */
const ALOFT = { height: 1500, colder: 1, turn: 35, wind: 5 };
/** Whether the change is deep: colder air or another wind high above the ground. */
function isAloft(before: Hour, now: Hour): boolean {
  const high = now.ground + ALOFT.height;
  const [wasTemp, nowTemp] = [at(before.levels, 'temp', high), at(now.levels, 'temp', high)];
  const [was, is] = [windAt(before, high), windAt(now, high)];
  const isColder = isNum(wasTemp) && isNum(nowTemp) && wasTemp - nowTemp >= ALOFT.colder;
  return isColder || (!!was && !!is && angleBetween(was.from, is.from) >= ALOFT.turn && is.speed >= ALOFT.wind);
}
/** The new air is still there while the wind has turned back by less than this and the air is this much colder than before, °C. */
const STAYS = { turn: 45, colder: 2 };
/** A front stays, the outflow of a storm does not. */
function stays(before: Hour, wind: Wind, later: Hour): boolean {
  const then = windOf(later);
  if (!then || angleBetween(then.from, wind.from) >= STAYS.turn) return false;
  return !isNum(later.temp) || !isNum(before.temp) || later.temp < before.temp - STAYS.colder;
}

interface Change {
  readonly cooler: number;
  readonly depth: number;
  readonly aloft: boolean;
  readonly stormy: boolean;
  readonly stays: boolean;
}
/** Least cooling of a front, °C; least cooling and greatest depth of a sea or lake breeze, °C and m. */
const FRONT = { cooler: 0.5 };
const BREEZE = { cooler: 1, deepest: 1400 };
function nameOf(change: Change): Arrival | null {
  if (change.aloft && change.cooler >= FRONT.cooler && (change.stays || !change.stormy)) return 'front';
  if (change.stormy) return 'outflow';
  return change.cooler >= BREEZE.cooler && change.depth < BREEZE.deepest ? 'breeze' : null;
}

/** Greatest gap between two forecasts for a comparison, and least time between two arrivals of the same kind, h. */
const APART = { max: 1.5, again: 4 };
/** Drawn heights above the ground: at least this for a front, between the other two for other air, m. */
const HEIGHT = { front: 1800, min: 250, max: 1100 };

export function arrivals(airs: readonly Air[]): Feature[] {
  const found: Feature[] = [];
  for (let i = 1; i < airs.length; i++) {
    const before = airs[i - 1].hour;
    const now = airs[i].hour;
    const [was, is] = [windOf(before), windOf(now)];
    if (!was || !is || now.hour - before.hour > APART.max || !isShift(was, is)) continue;
    const top = depthOf(before, now);
    const cooler = coolingOf(airs[i - 2]?.hour, before, now, airs[i + 1]?.hour ?? now);
    const kind = nameOf({
      cooler,
      depth: top - now.ground,
      aloft: isAloft(before, now),
      stormy: airs.slice(Math.max(0, i - 2), i + 1).some(({ storm }) => isStormy(storm)),
      stays: stays(before, is, (airs[i + 3] ?? airs.at(-1)!).hour)
    });
    if (!kind || found.some(feature => feature.kind === kind && now.hour - feature.hours[0] < APART.again)) continue;
    const wetter = isNum(now.dew) && isNum(before.dew) ? now.dew - before.dew : 0;
    found.push({
      kind,
      hours: [(before.hour + now.hour) / 2],
      lo: [now.ground],
      hi: [
        kind === 'front'
          ? Math.max(top, now.ground + HEIGHT.front)
          : clamp(top, now.ground + HEIGHT.min, now.ground + HEIGHT.max)
      ],
      values: [is.speed],
      facts: { was: was.from, now: is.from, wasSpeed: was.speed, speed: is.speed, cooler, wetter }
    });
  }
  return found;
}
