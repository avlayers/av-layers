import { expect, it, vi } from 'vitest';
import { step, xy } from '@av/pilot';
import { read, type Hour } from '@av/air';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NOW } from '../../test/served.ts';
import { clockAt } from '../clock.ts';
import { ready, valueOf } from '../reading.ts';
import { standIn } from '../standin.ts';
import { createAlong } from './along/index.ts';
import { momentIn } from './frames.ts';
import { RequestCache } from './requests.ts';
import { runFrom } from './runs/run.ts';
import { createHourOf, createWeeks } from './weeks.ts';

const VIENNA = clockAt('Europe/Vienna', NOW);

it('shares the profile across arrivals without sharing their timestamp, clock or interval validity', () => {
  const build = buildOf({ model: 'gfs', id: 'sparse', cycle: CYCLE, hours: [6, 9], intervalHours: 1 });
  let withdrawn = false;
  const run = runFrom(
    build,
    () => NOW,
    () => withdrawn
  );
  const frame = frameOf('f9');
  const hourOf = createHourOf();
  const at = (time: number, clock = VIENNA) =>
    hourOf(run, { now: frame, next: frame }, momentIn(build, time)!, time, clock)!;
  const boundary = CYCLE + 8 * HOUR;
  const before = at(boundary);
  const after = at(boundary + 1);
  const later = at(boundary + 2);
  const there = at(boundary + 2, clockAt('Asia/Kathmandu', NOW));
  expect([before.gust, before.rain, after.gust, after.rain]).toEqual([null, null, 6, 0]);
  expect([after.at, later.at, later.hour, there.hour]).toEqual([boundary + 1, boundary + 2, 10, 13.75]);
  expect(later.levels).toBe(after.levels);
  expect(there.levels).toBe(after.levels);
  expect(read(there).hour).toBe(there);
  expect(read(there).decks).toBe(read(after).decks);
  expect(read(there)).toEqual(read({ ...there }));
  expect(read(before).decks).not.toBe(read(after).decks);
  expect(standIn(later)).toBe(later);
  withdrawn = true;
  expect(standIn(later)).toBeUndefined();
});

it('bounds arrivals across speed changes and revisits without discarding profiles or refetching', () => {
  const build = buildOf({ model: 'gfs', id: 'one', cycle: CYCLE, hours: firstHours(24) });
  let withdrawn = false;
  const run = runFrom(
    build,
    () => NOW,
    () => withdrawn
  );
  const chain = () => ready([run]);
  const runs = { chain, over: chain, renew: vi.fn(), checkDevice: vi.fn(), leaveOut: vi.fn() };
  const clockOf = () => VIENNA;
  const frames = ready(new Map(build.manifest.frames.map(({ id }) => [id, frameOf(id)])));
  const dayOf = vi.fn(() => frames);
  const weeks = createWeeks({ runs, dayOf, requests: new RequestCache(), clockOf });
  const packs = () => ({ answers: [], lack: null, at: () => null });
  const along = createAlong({ weeks, runs, packs, clockOf });
  const start = xy(47.2, 11);
  const goal = step(start, 90, 100_000);
  const { at } = valueOf(along([start, goal], { model: null }, NOW))!;
  const arrival = (kmh: number, departure = 9) => at(goal, VIENNA.ms(departure + 100 / kmh))!;
  dayOf.mockClear();
  const profiles = new Set<Hour['levels']>();
  // Revisit the original speed after two passes over the daylight hours.
  // The first sample in an interval can be the shared profile itself. Probe a distinct instant.
  const profile = arrival(20.2);
  for (const base of [20, 30]) {
    const first = arrival(20.1);
    expect(arrival(20.1)).toBe(first);
    expect(first.levels).toBe(profile.levels);
    expect(read(first).decks).toBe(read(profile).decks);
    for (let i = 2; i <= 100; i++) {
      for (let t = 7; t < 20; t++) profiles.add(arrival(base + i / 10, t).levels);
    }
    // The air is either at the next frame or the one before it, regardless of speed.
    expect(profiles.size).toBeLessThanOrEqual(2 * build.manifest.frames.length);
    const again = arrival(20.1);
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
    expect(again.levels).toBe(first.levels);
    expect(again.at).toBe(VIENNA.ms(9 + 100 / 20.1));
  }
  expect(dayOf).not.toHaveBeenCalled();
  const last = arrival(20.1);
  expect(standIn(last)).toBe(last);
  withdrawn = true;
  expect(standIn(last)).toBeUndefined();
});
