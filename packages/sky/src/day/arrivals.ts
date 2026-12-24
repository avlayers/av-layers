/** New air arriving at the ground: the wind turns and the temperature falls out of step with the day. */
import { at } from '../air.ts';
import type { Hour } from '../hour.ts';
import { clamp, isNum, polar, turn } from '../math.ts';
import { windAt, type Air } from '../read/index.ts';
import { RULES as R } from '../rules.ts';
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
  Math.hypot(now.u - was.u, now.v - was.v) >= 5.5;

/** How deep the new air is: up to where the wind has not changed yet. */
function depthOf(before: Hour, { ground, levels }: Hour): number {
  let top = ground;
  for (const { z, u, v } of levels) {
    const old = windAt(before, z);
    if (z > ground + 3000 || !old || !isNum(u) || !isNum(v) || Math.hypot(u - old.u, v - old.v) < 2.5) break;
    top = z;
  }
  return top;
}
/** Degrees it got colder than the day itself makes it, going by the hour before. */
function coolingOf(earlier: Hour | undefined, before: Hour, now: Hour, next: Hour): number {
  if (!isNum(before.temp) || !isNum(now.temp)) return 0;
  const usual = isNum(earlier?.temp) ? clamp(before.temp - earlier.temp, -0.8, 1.5) : 0;
  return before.temp + usual - Math.min(now.temp, next.temp ?? now.temp);
}
/** The change reaches high up: colder there, or a new wind. */
function isAloft(before: Hour, now: Hour): boolean {
  const high = now.ground + 1500;
  const [wasTemp, nowTemp] = [at(before.levels, 'temp', high), at(now.levels, 'temp', high)];
  const [was, is] = [windAt(before, high), windAt(now, high)];
  const colder = isNum(wasTemp) && isNum(nowTemp) && wasTemp - nowTemp >= 1;
  return colder || (!!was && !!is && turn(was.from, is.from) >= 35 && is.speed >= 5);
}
/** A front stays; air blown out of a storm does not. */
function stays(before: Hour, wind: Wind, later: Hour): boolean {
  const then = windOf(later);
  if (!then || turn(then.from, wind.from) >= 45) return false;
  return !isNum(later.temp) || !isNum(before.temp) || later.temp < before.temp - 2;
}

interface Change {
  readonly cooler: number;
  readonly depth: number;
  readonly aloft: boolean;
  readonly stormy: boolean;
  readonly stays: boolean;
}
function nameOf(change: Change): Arrival | null {
  if (change.aloft && change.cooler >= 0.5 && (change.stays || !change.stormy)) return 'front';
  if (change.stormy) return 'outflow';
  return change.cooler >= 1 && change.depth < 1400 ? 'breeze' : null;
}

export function arrivals(airs: readonly Air[]): Thing[] {
  const found: Thing[] = [];
  for (let i = 1; i < airs.length; i++) {
    const before = airs[i - 1].hour;
    const now = airs[i].hour;
    const [was, is] = [windOf(before), windOf(now)];
    if (!was || !is || now.hour - before.hour > 1.5 || !isShift(was, is)) continue;
    const top = depthOf(before, now);
    const cooler = coolingOf(airs[i - 2]?.hour, before, now, airs[i + 1]?.hour ?? now);
    const kind = nameOf({
      cooler,
      depth: top - now.ground,
      aloft: isAloft(before, now),
      stormy: airs.slice(Math.max(0, i - 2), i + 1).some(({ storm }) => (storm ?? 0) >= 2),
      stays: stays(before, is, (airs[i + 3] ?? airs.at(-1)!).hour)
    });
    if (!kind || found.some(thing => thing.kind === kind && now.hour - thing.hours[0] < 4)) continue;
    const wetter = isNum(now.dew) && isNum(before.dew) ? now.dew - before.dew : 0;
    found.push({
      kind,
      hours: [(before.hour + now.hour) / 2],
      lo: [now.ground],
      hi: [kind === 'front' ? Math.max(top, now.ground + 1800) : clamp(top, now.ground + 250, now.ground + 1100)],
      k: [is.speed],
      fact: { was: was.from, now: is.from, wasSpeed: was.speed, speed: is.speed, cooler, wetter }
    });
  }
  return found;
}
