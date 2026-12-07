import { describe, expect, it } from 'vitest';
import { findBestSoaringDayKey, type SoaringHour } from './point-view-mode.ts';

/** Hours of two days at `utcHours` (default 10–15 h), each read from `hour(day, utcHour)`; undefined leaves the hour unread. */
function rank(hour: (day: string, at: number) => Partial<SoaringHour> | undefined, stars: boolean, utcHours: readonly number[] = [10, 11, 12, 13, 14, 15]) {
  const days = ['2026-12-07', '2026-12-08'];
  const hours = new Map(days.map(day => [day, utcHours.map(at => ({ validAt: `${day}T${String(at).padStart(2, '0')}:00:00.000Z` }))]));
  const map = new Map<string, SoaringHour>();
  for (const day of days) for (const at of utcHours) {
    const read = hour(day, at);
    if (read) map.set(`${day}T${String(at).padStart(2, '0')}:00:00.000Z`, { usableLiftTopM: 3000, terrainM: 1000, thermalVelocityMps: 2, surfaceWindMps: 3, stars: null, ...read });
  }
  return findBestSoaringDayKey(days, hours, map, stars);
}
const A = '2026-12-07', B = '2026-12-08';

describe('findBestSoaringDayKey', () => {
  it('prefers five good hours to one exuberant hour among hazards (STAR-03)', () => {
    // Day A: one 4½★ hour and five hazards; day B: five 4½★ hours and one hazard.
    expect(rank((day, at) => ({ stars: day === A ? (at === 12 ? 4.5 : null) : (at === 15 ? null : 4.5) }), true)).toBe(B);
    // Weak 1½★ hours in place of A's hazards still make a longer window than B's, so A wins on duration.
    expect(rank((day, at) => ({ stars: day === A ? (at === 12 ? 4.5 : 1.5) : (at === 15 ? null : 4.5) }), true)).toBe(A);
  });

  it('breaks a window at a hazard, an unknown hour or a sub-1★ hour', () => {
    // A: 10–11 and 13–15 around a hazard (3 h); B: 10–13 (4 h) then unknown.
    expect(rank((day, at) => day === A ? ({ stars: at === 12 ? null : 3 }) : at >= 14 ? undefined : { stars: 2 }, true)).toBe(B);
    expect(rank((day, at) => day === A ? ({ stars: at === 12 ? 0.5 : 3 }) : at >= 14 ? { stars: null } : { stars: 2 }, true)).toBe(B);
  });

  it('breaks ties on the mean, never the best hour', () => {
    expect(rank((day, at) => ({ stars: day === A ? (at === 12 ? 5 : 1) : 2.5 }), true)).toBe(B);
  });

  it('counts hours, not frames, on a 3-hourly day, and a missing frame breaks the window', () => {
    // 3-hourly 09, 12, 15: three frames cover 9 h; B misses 12 so its two frames are two 3 h windows.
    expect(rank((day, at) => day === B && at === 12 ? undefined : { stars: 2 }, true, [9, 12, 15])).toBe(A);
    // Hourly frames 10–13 then 3-hourly 16: the 3 h gap ends the window at 13.
    const hourly = [10, 11, 12, 13, 16];
    expect(rank((day, at) => ({ stars: day === A ? (at === 16 ? 1 : 2) : (at === 16 ? 5 : at >= 11 ? 3 : null) }), true, hourly)).toBe(A);
  });

  it('stars no day without a supported hour', () => {
    expect(rank(() => ({ stars: 0.5 }), true)).toBeNull();
    expect(rank(() => ({ stars: null }), true)).toBeNull();
    expect(rank(() => ({ usableLiftTopM: 1100, thermalVelocityMps: 0.2 }), false)).toBeNull();
  });

  it('keeps the depth or w* guard and the hour score without a star layer', () => {
    // Supported from 150 m depth or 0.4 m/s; missing terrain adds no depth.
    expect(rank((day, at) => day === A ? { terrainM: null, thermalVelocityMps: at < 13 ? 0.2 : 1 } : { thermalVelocityMps: 0.2, usableLiftTopM: at < 14 ? 1200 : 1100 }, false)).toBe(B);
    // Same duration: the stronger mean wins; missing surface wind or terrain never raises it.
    expect(rank(day => day === A ? {} : { surfaceWindMps: null }, false)).toBe(A);
    expect(rank(day => day === A ? { terrainM: null } : {}, false)).toBe(B);
  });
});
