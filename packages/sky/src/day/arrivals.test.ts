import { describe, expect, it } from 'vitest';
import { hour, levelsAt } from '../../test/make.ts';
import type { Hour } from '../hour.ts';
import { vector } from '../math.ts';
import { read } from '../read/index.ts';
import { arrivals } from './arrivals.ts';

interface Air {
  readonly from: number;
  readonly speed?: number;
  readonly temp: number;
  /** The new air reaches this height above the ground, m, in wind from the west. */
  readonly deep?: number;
  /** The temperature 1,500 m above the ground. */
  readonly high?: number;
  readonly storm?: Hour['storm'];
}
const GROUND = 600;
function hourOf(at: number, { from, speed = 4, temp, deep = 0, high = 5, storm = 0 }: Air): Hour {
  const [u, v] = vector({ speed, from });
  const heights = Array.from({ length: 32 }, (_, i) => 100 + i * 100);
  const levels = levelsAt(
    ...heights.map(z => {
      const [east, north] = z <= deep ? [u, v] : [4, 0];
      return [GROUND + z, temp + ((high - temp) * z) / 1500, -10, east, north] as const;
    })
  );
  return hour(at, { ground: GROUND, temp, dew: 5, u, v, storm, levels });
}
const day = (...hours: readonly Air[]) => arrivals(hours.map((air, i) => read(hourOf(10 + i, air))));
const kinds = (...hours: readonly Air[]) => day(...hours).map(({ kind }) => kind);

/* a warm morning with wind from the south, 20 to 22 °C */
const WARM: readonly Air[] = [
  { from: 180, temp: 20 },
  { from: 180, temp: 21 },
  { from: 180, temp: 22 }
];
const warm = WARM.at(-1)!;

describe('arrival of new air', () => {
  it('is a front if the air is colder at height as well, and stays', () => {
    const cold = { from: 300, speed: 6, temp: 17, deep: 2000, high: 3 };
    const [front, ...more] = day(...WARM, cold, cold, cold, cold);
    expect([front!.kind, more]).toEqual(['front', []]);
    expect([front!.hours, front!.lo, front!.hi]).toEqual([[12.5], [GROUND], [GROUND + 2000]]);
  });
  it('is a sea or lake breeze if only the lowest air is new', () => {
    const cool = { from: 60, temp: 20, deep: 500 };
    expect(day(...WARM, cool, cool)).toMatchObject([{ kind: 'breeze', hi: [GROUND + 500] }]);
    expect(kinds(...WARM, { ...cool, deep: 1500 }, cool)).toEqual([]);
    const drawn = (deep: number) => day(...WARM, { ...cool, deep }, cool)[0]!.hi[0]! - GROUND;
    expect([drawn(100), drawn(1300)]).toEqual([250, 1100]);
    expect(kinds(...WARM, { ...cool, temp: 22.1 }, { ...cool, temp: 22.1 })).toEqual([]);
  });
  it('is the outflow of a storm nearby, and ends soon', () => {
    const gust = { from: 300, speed: 9, temp: 17, deep: 900, high: 3, storm: 2 } as const;
    expect(kinds(...WARM, gust, warm, warm, warm)).toEqual(['outflow']);
    expect(kinds(...WARM, gust, { ...gust, storm: 0 }, { ...gust, storm: 0 }, { ...gust, storm: 0 })).toEqual([
      'front'
    ]);
  });
  it('needs a change in wind direction or speed', () => {
    const cool = (from: number, speed = 4) =>
      kinds(...WARM, { from, speed, temp: 20, deep: 500 }, { from, speed, temp: 20 });
    expect([cool(231), cool(229), cool(231, 2.4), cool(180, 9.6)]).toEqual([['breeze'], [], [], ['breeze']]);
  });
  it('is not reported across a gap, nor twice within four hours', () => {
    const cool = { from: 60, temp: 20, deep: 500 };
    const apart = [hourOf(10, WARM[1]!), hourOf(12, cool), hourOf(13, cool)].map(read);
    expect(arrivals(apart)).toEqual([]);
    const back = { from: 180, temp: 18, deep: 500 };
    expect(kinds(...WARM, cool, back, back)).toEqual(['breeze']);
    expect(kinds(...WARM, cool, warm, warm, warm, cool, cool)).toEqual(['breeze', 'breeze']);
  });
  it('is not reported between values three hours apart: an ordinary evening changes as much', () => {
    const cool = { from: 60, temp: 20, deep: 500 };
    const hourly = [warm, warm, warm, cool, cool, cool].map((air, i) => hourOf(10 + i, air));
    const everyThird = hourly.map((one, i) => ({ ...one, validAt: hourly[i < 3 ? 1 : 4]!.at }));
    expect([hourly, everyThird].map(hours => arrivals(hours.map(read)).length)).toEqual([1, 0]);
  });
  it('is not reported without wind data', () => {
    const [before, now] = [hourOf(10, warm), hourOf(11, { from: 60, temp: 20, deep: 500 })];
    expect(arrivals([before, { ...now, u: null }].map(read))).toEqual([]);
    expect(arrivals([{ ...before, v: null }, now].map(read))).toEqual([]);
    expect(arrivals([])).toEqual([]);
  });
});
