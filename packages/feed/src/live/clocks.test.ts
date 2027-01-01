import { afterEach, expect, it, vi } from 'vitest';
import { blank, LOADING } from '../reading.ts';
import { hasMissingParts } from '../retry.ts';
import { Clocks } from './clocks.ts';

const NOON = Date.UTC(2026, 7, 13, 12);
const INNSBRUCK = { lat: 47.1, lon: 11.3 };

afterEach(() => {
  vi.useRealTimers();
});
it('has the time zone of the device until the one of the place is known, and says so', async () => {
  vi.useFakeTimers();
  const clocks = new Clocks(() => NOON);
  const zoneAt = (_lat: number, lon: number): string => (lon > 0 ? 'Europe/Vienna' : 'America/New_York');
  const zones = vi.fn(async () => zoneAt).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const onChange = vi.fn();
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  expect(clocks.at(INNSBRUCK)).toMatchObject({ zone: device, lack: LOADING });
  const loaded = clocks.load(zones, onChange);
  await vi.advanceTimersByTimeAsync(10);
  expect(clocks.at(INNSBRUCK).lack).toEqual(blank('failed'));
  await vi.advanceTimersByTimeAsync(1000);
  await loaded;
  expect(onChange).toHaveBeenCalledTimes(2);
  const [here, there] = [clocks.at(INNSBRUCK), clocks.at({ lat: 42, lon: -73 })];
  expect([here.zone, here.now, here.lack, there.now]).toEqual(['Europe/Vienna', 14, undefined, 8]);
});
it('reads the time once a minute', async () => {
  let now = NOON;
  const clocks = new Clocks(() => now);
  await clocks.load(
    async () => () => 'Europe/Vienna',
    () => {}
  );
  const first = clocks.at(INNSBRUCK);
  now += 59_000;
  expect(clocks.at(INNSBRUCK)).toBe(first);
  now += 1000;
  expect(clocks.at(INNSBRUCK).now).toBeCloseTo(14 + 1 / 60);
});
it('stops retrying cleanly on abort without unhandled rejections or lingering timers', async () => {
  vi.useFakeTimers();
  const clocks = new Clocks(() => NOON);
  const controller = new AbortController();
  const zones = vi.fn(async () => Promise.reject<(_lat: number, _lon: number) => string>(new TypeError('offline')));
  const onChange = vi.fn();
  const loaded = clocks.load(zones, onChange, controller.signal);
  await vi.advanceTimersByTimeAsync(10);
  expect([onChange.mock.calls.length, hasMissingParts(), vi.getTimerCount()]).toEqual([1, true, 1]);

  controller.abort();
  await expect(loaded).resolves.toBeUndefined();
  expect([hasMissingParts(), vi.getTimerCount()]).toEqual([false, 0]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect([zones.mock.calls.length, onChange.mock.calls.length]).toEqual([1, 1]);
});
it('skips applying zones or notifying when aborted in the settlement microtask', async () => {
  const clocks = new Clocks(() => NOON);
  const controller = new AbortController();
  let resolveZones!: (fn: (_lat: number, _lon: number) => string) => void;
  const zones = () =>
    new Promise<(_lat: number, _lon: number) => string>(resolve => {
      resolveZones = resolve;
    });
  const onChange = vi.fn();
  const loaded = clocks.load(zones, onChange, controller.signal);
  resolveZones(() => 'Europe/Vienna');
  controller.abort();
  await loaded;
  expect(onChange).not.toHaveBeenCalled();
  expect(clocks.at(INNSBRUCK).lack).toBe(LOADING);
});

it('keeps distinct zones on either side of a border inside one map cell', async () => {
  const clocks = new Clocks(() => NOON);
  const zone = vi.fn((lat: number) => (lat < 41.88 ? 'Europe/Lisbon' : 'Europe/Madrid'));
  await clocks.load(
    async () => zone,
    () => {}
  );
  const north = { lat: 41.881, lon: -7.721 };
  const south = { lat: 41.8798, lon: -7.721 };
  const first = clocks.at(north);
  expect(clocks.at(south).ms(12)).toBe(first.ms(12) + 3_600_000);
  expect(clocks.at(north)).toBe(first);
  expect(zone).toHaveBeenCalledTimes(2);
});
