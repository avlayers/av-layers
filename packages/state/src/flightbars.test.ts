import { beforeEach, expect, it, vi } from 'vitest';
import { blank, clockAt, LOADING, ready, valueOf, type Feed, type Reading } from '@av/feed';
import { NO_BAR, type Bar } from './bar.ts';
import { dayBars, provideBars } from './bars.ts';
import { syncClock } from './clock.ts';
import { connect, invalidate } from './feed.ts';
import { flightBars, isCalculating } from './flightbars.ts';
import { S } from './state.ts';
import { dayHours, setDayHours } from './time.ts';

const clock = clockAt('Europe/Vienna', Date.UTC(2026, 7, 13, 8));
connect({ clock: () => clock, subscribe: () => () => {} } as unknown as Feed);
/* the first look at another clock moves the open time to its days */
syncClock();
const barAt = vi.fn((t: number): Bar => ({ ...NO_BAR, name: `${key} ${t}` }));
let key = 'a';
let lack: Reading<never> | null = null;
let isDragged = false;
const make = () => flightBars({ keyOf: () => key, barAt, awaited: () => lack, isDragged: () => isDragged });
const idle = async (): Promise<void> => {
  while (isCalculating()) await new Promise(done => setTimeout(done, 0));
};
const [FIRST] = dayHours();
const firstBar = (bars: Reading<readonly Bar[]>): Partial<Bar> | undefined => valueOf(bars)?.[0];
/** The days in the order of their work. */
const daysDone = (): readonly number[] => [...new Set(barAt.mock.calls.map(([t]) => Math.floor(t / 24)))];

beforeEach(() => {
  barAt.mockClear();
  Object.assign(S, { t: 2 * 24 + 13 });
  [key, lack, isDragged] = ['a', null, false];
});
it('begin with the open day, and are ready later', async () => {
  const { on } = make();
  expect([0, 1, 2].map(day => firstBar(on(day))?.soon)).toEqual([true, true, true]);
  expect(barAt).not.toHaveBeenCalled();
  await idle();
  expect(daysDone()).toEqual([2, 0, 1]);
  expect(barAt).toHaveBeenCalledTimes(3 * dayHours().length);
  expect(firstBar(on(1))?.name).toBe(`a ${24 + FIRST!}`);
  expect([on(1), isCalculating()]).toEqual([on(1), false]);
});
it('keep the last ones on the screen until the next ones are ready, but not for a new flight', async () => {
  const { on, forget } = make();
  on(2);
  await idle();
  key = 'b';
  expect(firstBar(on(2))?.name).toMatch(/^a/);
  await idle();
  expect(firstBar(on(2))?.name).toMatch(/^b/);
  key = 'c';
  forget();
  expect(firstBar(on(2))?.soon).toBe(true);
  await idle();
});
it('are not calculated while something is dragged, or while data are missing', async () => {
  const { on } = make();
  isDragged = true;
  expect(firstBar(on(2))?.soon).toBe(true);
  isDragged = false;
  lack = LOADING;
  expect(firstBar(on(2))?.soon).toBe(true);
  lack = blank('outside');
  expect(on(2)).toBe(lack);
  await idle();
  expect(barAt).not.toHaveBeenCalled();
});
it('are calculated anew if another flight asks for them during their work', async () => {
  const { on } = make();
  barAt.mockImplementation(t => {
    if (barAt.mock.calls.length === 3) {
      key = 'b';
      on(2);
    }
    return { ...NO_BAR, name: `${key} ${t}` };
  });
  on(2);
  await idle();
  expect(firstBar(on(2))?.name).toMatch(/^b/);
  barAt.mockImplementation(t => ({ ...NO_BAR, name: `${key} ${t}` }));
});
it('are dropped with their flight, and finished if only the data are new', async () => {
  const { on } = make();
  let [other, version] = ['a', false];
  barAt.mockImplementation(t => {
    if (barAt.mock.calls.length === 3) {
      key = other;
      if (version) invalidate();
    }
    return { ...NO_BAR, name: `${key} ${t}` };
  });
  other = 'b';
  on(2);
  await idle();
  expect(barAt).toHaveBeenCalledTimes(3);
  barAt.mockClear();
  version = true;
  on(2);
  await idle();
  expect(barAt).toHaveBeenCalledTimes(dayHours().length);
  /* older data are shown, and new ones asked for */
  expect(firstBar(on(2))?.name).toMatch(/^b/);
  expect(isCalculating()).toBe(true);
  await idle();
  barAt.mockImplementation(t => ({ ...NO_BAR, name: `${key} ${t}` }));
});
it('stops scheduled work cleanly when a drag starts and resumes after drag ends', async () => {
  vi.useFakeTimers();
  try {
    const { on } = make();
    on(2);
    expect(isCalculating()).toBe(true);
    isDragged = true;
    vi.advanceTimersByTime(10);
    expect([isCalculating(), vi.getTimerCount(), barAt.mock.calls.length]).toEqual([false, 0, 0]);
    isDragged = false;
    on(2);
    vi.runAllTimers();
    expect([isCalculating(), firstBar(on(2))?.name]).toEqual([false, `a ${2 * 24 + FIRST!}`]);
  } finally {
    vi.useRealTimers();
  }
});
it('bounds the shown fallback cache across many days', async () => {
  const { on } = make();
  for (let day = 0; day < 85; day++) {
    on(day);
    await idle();
  }
  key = 'b';
  expect(firstBar(on(0))?.soon).toBe(true);
  expect(firstBar(on(84))?.name).toMatch(/^a/);
  await idle();
});

it('drops old hills when the local daylight hours change while the flight loads', () => {
  const hours = dayHours();
  const before = S.pane;
  try {
    S.pane = 'route';
    provideBars('route', { name: () => '', place: () => null, bars: () => ready(hours.map(() => NO_BAR)) });
    dayBars(0);
    setDayHours(hours[0]! + 2, hours.at(-1)!);
    lack = LOADING;
    expect(valueOf(make().on(0))).toHaveLength(dayHours().length);
  } finally {
    S.pane = before;
    setDayHours(hours[0]!, hours.at(-1)!);
  }
});
