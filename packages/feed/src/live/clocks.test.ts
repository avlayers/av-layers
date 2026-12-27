import { afterEach, expect, it, vi } from 'vitest';
import { blank, LOADING } from '../reading.ts';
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
