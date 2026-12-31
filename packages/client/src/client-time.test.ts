import { afterEach, describe, expect, it, vi } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { drawableFrames, formatPlaceTime, formatRunAge, hourlyFrameCount, runCycle, formatViewerTime, localMs, mapForecastHorizonNotice, buildAgeMs, longitudeOffsetHours, placeDateKey, selectHostFrame, watchBuildExpiry } from './index';

afterEach(() => vi.useRealTimers());

it('keeps the clock on its own side of the date line at exact boundaries', () => {
  expect([179.99, 180, 540, -179.99, -180, -540].map(longitudeOffsetHours)).toEqual([12, 12, 12, -12, -12, -12]);
});

it('prints place time as local clock with UTC in parentheses', () => {
  expect(formatPlaceTime(Date.parse('2026-10-30T06:00:00.000Z'), -60, 'stamp')).toBe('Oct 30, 05:00 (06:00 UTC)');
  expect(formatPlaceTime(Date.parse('2026-10-30T00:30:00.000Z'), -60, 'clock')).toBe('23:30 (00:30 UTC)');
  expect(placeDateKey(Date.parse('2026-10-30T00:30:00.000Z'), -60)).toBe('2026-10-29');
  expect(formatPlaceTime(Number.NaN, 0)).toBe('—');
});

it('prints the viewer clock from the requested zone, including a date split', () => {
  expect(formatViewerTime(Date.parse('2026-10-30T12:00:00.000Z'), 'America/New_York')).toBe('Oct 30, 2026, 08:00 (12:00 UTC)');
  expect(formatViewerTime(Date.parse('2026-01-01T02:00:00.000Z'), 'America/New_York')).toBe('Dec 31, 2025, 21:00 (Jan 1, 2026, 02:00 UTC)');
  expect(formatViewerTime(Date.parse('2026-10-30T12:00:00.000Z'), 'Not/AZone')).toBe('Oct 30, 2026, 12:00 (12:00 UTC)');
  expect(formatViewerTime(Number.NaN, 'UTC')).toBe('—');
});

it('expires at the deadline without waiting for the freshness interval', () => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  const expire = vi.fn(); const dispose = watchBuildExpiry(1000, expire, []);
  vi.advanceTimersByTime(999); expect(expire).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1); expect(expire).toHaveBeenCalledTimes(1);
  dispose();
});

it.each(['visibilitychange', 'pageshow', 'focus'])('checks expiry on %s after timer throttling', event => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  const target = new EventTarget(), expire = vi.fn();
  const dispose = watchBuildExpiry(1000, expire, [target]);
  vi.setSystemTime(1001); target.dispatchEvent(new Event(event));
  expect(expire).toHaveBeenCalledTimes(1);
  vi.runAllTimers(); expect(expire).toHaveBeenCalledTimes(1);
  dispose();
});

it('cancels expiry timers and resume listeners on build replacement or teardown', () => {
  vi.useFakeTimers(); vi.setSystemTime(0);
  const target = new EventTarget(), expire = vi.fn();
  const dispose = watchBuildExpiry(1000, expire, [target]); dispose();
  vi.setSystemTime(1001); target.dispatchEvent(new Event('pageshow')); vi.runAllTimers();
  expect(expire).not.toHaveBeenCalled();
});

it('supports an injected clock for expiry checks on resume', () => {
  vi.useFakeTimers();
  let clock = 0;
  const target = new EventTarget(), expire = vi.fn();
  const dispose = watchBuildExpiry(1000, expire, [target], () => clock);
  clock = 1001;
  target.dispatchEvent(new Event('visibilitychange'));
  expect(expire).toHaveBeenCalledTimes(1);
  dispose();
});

const frames = [
  { id: 'f003', validTime: '2026-10-30T03:00:00.000Z', intervalStart: '2026-10-30T00:00:00.000Z', intervalEnd: '2026-10-30T06:00:00.000Z' },
  { id: 'f006', validTime: '2026-10-30T06:00:00.000Z', intervalStart: '2026-10-30T03:00:00.000Z', intervalEnd: '2026-10-30T09:00:00.000Z' },
  { id: 'f009', validTime: '2026-10-30T09:00:00.000Z', intervalStart: '2026-10-30T06:00:00.000Z', intervalEnd: '2026-10-30T12:00:00.000Z' }
];

it('calculates age from build creation rather than fetch time', () => {
  expect(buildAgeMs('2026-10-30T00:00:00.000Z', Date.parse('2026-10-30T06:00:00.000Z'))).toBe(6 * 3600_000);
  expect(buildAgeMs('2026-10-30T07:00:00.000Z', Date.parse('2026-10-30T06:00:00.000Z'))).toBe(0);
});

describe('frame selection', () => {
  it('follows the latest frame at or before the host time', () => {
    const at = (value: string) => Date.parse(value);
    expect(selectHostFrame(frames, at('2026-10-30T04:59:00.000Z'))?.id).toBe('f003');
    expect(selectHostFrame(frames, at('2026-10-30T06:00:00.000Z'))?.id).toBe('f006');
    expect(selectHostFrame(frames, at('2026-10-30T02:00:00.000Z'))?.id).toBe('f003');
    expect(selectHostFrame(frames, at('2026-10-30T18:00:00.000Z'))?.id).toBe('f009');
    expect(selectHostFrame([], at('2026-10-30T06:00:00.000Z'))).toBeNull();
    expect(selectHostFrame(frames, Number.NaN)).toBeNull();
  });
});

it('shows map forecast exhaustion at the last valid time, independently of interval ends or retention', () => {
  const manifest = { frames: [...frames].reverse() };
  const horizon = Date.parse('2026-10-30T09:00:00Z');
  expect(mapForecastHorizonNotice(manifest, horizon - 1)).toBeNull();
  expect(mapForecastHorizonNotice(manifest, horizon)).toContain('Forecast ended 2026-10-30T09:00:00.000Z');
  expect(mapForecastHorizonNotice(manifest, horizon, () => 'Oct 30, 09:00 (09:00 UTC)')).toContain('Forecast ended Oct 30, 09:00 (09:00 UTC)');
  expect(mapForecastHorizonNotice(manifest, horizon + 6 * 3600_000)).toContain('Forecast ended');
});

it('uses the rendered prefix when the point forecast continues', () => {
  const manifest = { frames, version: 5, mapFrameCount: 2 };
  const horizon = Date.parse(frames[1].validTime);
  expect(mapForecastHorizonNotice(manifest, horizon - 1)).toBeNull();
  expect(mapForecastHorizonNotice(manifest, horizon)).toContain(`Forecast ended ${frames[1].validTime}`);
  expect(horizon).toBeLessThan(Date.parse(frames.at(-1)!.validTime));
});

describe('formatRunAge', () => {
  const now = Date.parse('2026-11-25T15:00:00Z');
  it.each([
    ['2026-11-25T14:30:00Z', '14Z run · 30 min old'],
    ['2026-11-25T06:00:00Z', '06Z run · 9 h old'],
    ['2026-11-22T00:00:00Z', '00Z run · 4 d old'],
    ['not a time', '']
  ])('labels %s as %s', (cycle, label) => {
    expect(formatRunAge(cycle, now)).toBe(label);
  });
});

describe('runCycle', () => {
  const run = (forcingCycle?: unknown) => ({ cycle: '2026-12-13T12:00:00.000Z',
    source: { provider: 'p', provenanceKey: 'k', provenanceSha256: 'a'.repeat(64), ...(forcingCycle === undefined ? {} : { forcingCycle }) } });
  it('names a regional run by its parent run, so its age counts from the data it was forced with', () => {
    // Virginia 12Z committed at 09:51Z from RRFS 06Z: the old label read "12Z run · 0 min old".
    const now = Date.parse('2026-12-13T09:51:00Z');
    expect(formatRunAge(run().cycle, now)).toBe('12Z run · 0 min old');
    expect(formatRunAge(runCycle(run('2026-12-13T06:00:00.000Z')), now)).toBe('06Z run · 4 h old');
  });
  it.each([undefined, 42, 'not a time', '2026-12-13T13:00:00.000Z', '2026-12-12T12:00:00.000Z', '2026-12-13T06:30:00.000Z'])('keeps the cycle for forcing cycle %s', forcing => {
    expect(runCycle(run(forcing))).toBe('2026-12-13T12:00:00.000Z');
  });
});

describe('localMs DST transitions', () => {
  it('picks the first occurrence on fall-back in UTC+ and UTC- zones', () => {
    expect(new Date(localMs('2026-10-25', 150, 'Europe/Zurich')).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(new Date(localMs('2026-10-25', 180, 'Europe/Zurich')).toISOString()).toBe('2026-10-25T02:00:00.000Z');
    expect(new Date(localMs('2026-04-05', 150, 'Pacific/Auckland')).toISOString()).toBe('2026-04-04T13:30:00.000Z');
    expect(new Date(localMs('2026-04-05', 180, 'Pacific/Auckland')).toISOString()).toBe('2026-04-04T15:00:00.000Z');
    expect(new Date(localMs('2026-04-05', 105, 'Australia/Lord_Howe')).toISOString()).toBe('2026-04-04T14:45:00.000Z');
    expect(new Date(localMs('2026-10-25', 90, 'Europe/London')).toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(new Date(localMs('2026-11-01', 90, 'America/Denver')).toISOString()).toBe('2026-11-01T07:30:00.000Z');
  });

  it('handles spring-forward skipped hours in UTC+ and UTC- zones', () => {
    expect(new Date(localMs('2026-03-29', 150, 'Europe/Zurich')).toISOString()).toBe('2026-03-29T00:30:00.000Z');
    expect(new Date(localMs('2026-09-27', 150, 'Pacific/Auckland')).toISOString()).toBe('2026-09-26T13:30:00.000Z');
    expect(new Date(localMs('2026-03-08', 150, 'America/Denver')).toISOString()).toBe('2026-03-08T08:30:00.000Z');
    expect(new Date(localMs('2026-09-06', 30, 'America/Santiago')).toISOString()).toBe('2026-09-06T04:30:00.000Z');
  });
});

describe('hourlyFrameCount', () => {
  const cycle = '2026-12-09T12:00:00.000Z';
  const manifest = (model: string, mapFrameCount?: number) => {
    const frames = getProduct(model)!.frameHours.map(hour => {
      const at = new Date(Date.parse(cycle) + hour * 3_600_000).toISOString();
      return { id: `f${hour}`, validTime: at, intervalStart: at, intervalEnd: at };
    });
    return { model, cycle, frames, ...mapFrameCount === undefined ? {} : { mapFrameCount } };
  };
  it('ends at the last hourly frame, hour 72 included, however far the map goes (#1546)', () => {
    expect(hourlyFrameCount(manifest('gfs', 72))).toBe(72);
    expect(hourlyFrameCount(manifest('gfs', 103))).toBe(72);
    expect(manifest('gfs').frames[71]!.id).toBe('f72');
  });
  it('is the map where it ends sooner or the model never widens', () => {
    expect(hourlyFrameCount(manifest('gfs', 48))).toBe(48);
    expect(hourlyFrameCount(manifest('icon-eu'))).toBe(getProduct('icon-eu')!.frameHours.length);
  });
});

it('draws only the hourly map a pack holds when a long map comes from the device (#1546)', () => {
  const cycle = '2026-12-09T12:00:00.000Z';
  const frames = getProduct('gfs')!.frameHours.map(hour => {
    const at = new Date(Date.parse(cycle) + hour * 3_600_000).toISOString();
    return { id: `f${hour}`, validTime: at, intervalStart: at, intervalEnd: at };
  });
  const manifest = { model: 'gfs', cycle, frames, mapFrameCount: 103 } as unknown as Parameters<typeof drawableFrames>[0]['manifest'];
  expect(drawableFrames({ manifest })).toHaveLength(103);
  expect(drawableFrames({ manifest, fromDevice: true })).toHaveLength(72);
});
