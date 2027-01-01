import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { xy } from '@av/pilot';
import { createAreas } from './areas.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const FIRST = Date.UTC(2026, 6, 1);
const NOW = FIRST + 12 * 3_600_000;
const sample = (offline = false) => createAreas(FIRST, { net: offline ? 'off' : 'on' }, () => {});
const statuses = (areas: ReturnType<ReturnType<typeof sample>['now']>) =>
  Object.fromEntries(areas.list.map(({ id, status }) => [id, status]));

it('has an area in every state, a route and a launch that it follows', () => {
  const areas = sample().now(NOW);
  expect(statuses(areas)).toEqual({
    zillertal: 'stopped',
    stubai: 'whole',
    achensee: 'whole',
    karwendel: 'whole',
    elfer: 'whole'
  });
  expect(areas.list.map(({ follows }) => follows)).toEqual([null, null, null, 'route', 'launch']);
  expect(areas.list.find(({ id }) => id === 'zillertal')?.made).not.toBeNull();
});
it('holds some areas for one model only', () => {
  const achensee = sample()
    .now(NOW)
    .list.find(({ id }) => id === 'achensee')!;
  expect([achensee.heldFor('gfs'), achensee.heldFor('icon-eu')]).toEqual([{ box: expect.any(Array) }, null]);
});
it('lists a new area at once, downloads it after the one before it, and stops and retries them', () => {
  const phone = sample();
  const box = [0, 0, 100, 100] as const;
  phone.now(NOW).keep('One', { box });
  phone.now(NOW).keep('Two', { box: [200, 0, 300, 100] });
  vi.advanceTimersByTime(1);
  expect([
    statuses(phone.now(NOW))['area1'],
    statuses(phone.now(NOW))['area2'],
    phone.now(NOW).covering({ box })
  ]).toEqual(['active', 'waiting', 'active']);
  phone.now(NOW).stop();
  expect([statuses(phone.now(NOW))['area1'], statuses(phone.now(NOW))['area2'], phone.now(NOW).busy]).toEqual([
    'stopped',
    'stopped',
    false
  ]);
  phone.now(NOW).retry();
  vi.advanceTimersByTime(60_000);
  expect([statuses(phone.now(NOW))['area1'], statuses(phone.now(NOW))['area2']]).toEqual(['whole', 'whole']);
});
it('reads a frame inside two whole areas as whole, and one across their edge as not covered', () => {
  const phone = sample();
  phone.now(NOW).keep('West', { box: [0, 0, 100, 100] });
  phone.now(NOW).keep('East', { box: [100, 0, 200, 100] });
  vi.advanceTimersByTime(60_000);
  const areas = phone.now(NOW);
  expect([areas.covering({ box: [50, 10, 150, 90] }), areas.covering({ box: [150, 50, 250, 90] })]).toEqual([
    'whole',
    null
  ]);
});
it('deletes its own areas, never those that follow a launch or the route', () => {
  const phone = sample();
  for (const id of ['stubai', 'elfer', 'karwendel']) phone.now(NOW).drop(id);
  expect(phone.now(NOW).list.map(({ id }) => id)).toEqual(['zillertal', 'achensee', 'karwendel', 'elfer']);
});
it('finds the area of a starred launch, and cannot weigh a frame offline', () => {
  expect(sample().now(NOW).forLaunch(xy(47.0986, 11.3243))?.id).toBe('elfer');
  expect(
    sample(true)
      .now(NOW)
      .weigh({ box: [0, 0, 1, 1] })
  ).toEqual({ state: 'blank', why: 'offline' });
});
