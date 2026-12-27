import { expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { retainedProfileBuild } from '~tests/client-point-fixture';
import type { Api } from '../src/forecast.ts';
import { overnightRain } from '../src/rain.ts';

/** The run starts at 01:00 local (UTC+1), each frame holding the hour before it. */
const build = retainedProfileBuild(), cycle = Date.parse(build.manifest.cycle), HOUR = 3_600_000, signal = new AbortController().signal;
const night = { from: cycle - 7 * HOUR, to: cycle + 6 * HOUR, timeZone: 'Europe/Zurich', now: cycle + 8 * HOUR, signal };
type Rate = (hour: number) => number | null;
/** The hours before and after the cycle, `rate` in mm/h by the hour that ends. */
const frames = (rate: Rate, from = 1, to = 24) => Array.from({ length: to - from + 1 }, (_, i) => {
  const hour = from + i, value = rate(hour), at = (h: number) => new Date(cycle + h * HOUR).toISOString();
  return { id: `h${hour}`, validTime: at(hour), intervalStart: at(hour - 1), intervalEnd: at(hour), layers: { 'precip-rate': { status: value === null ? 'unavailable' : 'valid', value } } };
});
const row = (hours: number, buildId: string) => ({ buildId, cycle: new Date(cycle + hours * HOUR).toISOString(), expiresAt: new Date(cycle + 48 * HOUR).toISOString() });
/** An API whose earlier run began `hours` before this one. */
function api(rate: Rate, retained = [row(0, 'now'), row(-6, 'short'), row(-12, 'long'), row(-18, 'older')]) {
  const earlier = frames(rate, -11, 12), sample = vi.fn(async (_: PinnedBuild, { frames: ids }: { frames?: 'all' | readonly string[] }) => ({ frames: earlier.filter(frame => ids!.includes(frame.id)) }));
  const latest = vi.fn(async () => ({ ...build, retained })), run = vi.fn(async (_: string, buildId: string) => ({ ...build, manifest: { ...build.manifest, buildId, frames: earlier } }));
  return { client: { latest, run, sample } as unknown as Api, latest, run, sample };
}
const rain = (rate: Rate, client: Api, times = night) => overnightRain(client, build, frames(rate), { lat: 46, lon: 9 }, times);

it('adds the hours to sunrise once each, cut at both ends', async () => {
  const { client, latest } = api(() => 9);
  // 1 mm/h from 01:00: half an hour, five whole ones, and half of the one the sun rises in.
  expect(await rain(() => 1, client, { ...night, from: cycle + HOUR / 2, to: cycle + 6.5 * HOUR })).toEqual({ from: '01:30', to: '07:30', mm: 6 });
  expect(latest).not.toHaveBeenCalled();
  // Frames that hold three hours each, an hour apart, still add each hour once.
  const wide = frames(() => 1).map(frame => ({ ...frame, intervalStart: new Date(Date.parse(frame.validTime) - 3 * HOUR).toISOString() }));
  expect(await overnightRain(client, build, wide, { lat: 46, lon: 9 }, { ...night, from: cycle })).toMatchObject({ mm: 6 });
});

it('takes the hours before the run from the newest kept run that has them', async () => {
  const { client, run, sample } = api(hour => hour <= 0 ? 2 : 50);
  expect(await rain(() => 0, client)).toEqual({ from: '18:00', to: '07:00', mm: 14, from_run: 'long' });
  expect(run).toHaveBeenCalledWith(build.manifest.model, 'long', { signal: expect.any(AbortSignal) });
  expect(sample.mock.calls[0]![1]).toMatchObject({ layers: ['precip-rate'], frames: ['h-6', 'h-5', 'h-4', 'h-3', 'h-2', 'h-1', 'h0'] });
});

it('never calls a night dry that it did not read', async () => {
  const partial = { from: '18:00', to: '07:00', mm_partial: 0, hours_not_read: 7 };
  expect(await rain(() => 0, api(() => 2, [row(-6, 'short')]).client)).toEqual(partial);
  const { client, run } = api(() => 2);
  run.mockRejectedValue(new Error('gone'));
  expect(await rain(() => 0, client)).toEqual(partial);
  // Expiring within minutes, it may be gone before it is read.
  const { client: old, run: opened } = api(() => 2, [{ ...row(-12, 'long'), expiresAt: new Date(night.now + 5 * 60_000).toISOString() }]);
  expect(await rain(() => 0, old)).toEqual(partial);
  expect(opened).not.toHaveBeenCalled();
  // One unread hour of the run's own, and a night nobody read.
  expect(await rain(hour => hour === 3 ? null : 0, api(() => 0).client)).toMatchObject({ mm_partial: 0, hours_not_read: 1 });
  expect(await rain(() => null, api(() => null).client)).toEqual({ from: '18:00', to: '07:00', mm_partial: null, hours_not_read: 13 });
});

it('does not wait long for an earlier run, and stops with its caller', async () => {
  const { client, run } = api(() => 2);
  run.mockImplementation((async (_: string, __: string, { signal: reads }: { signal: AbortSignal }) => new Promise((_done, fail) => { if (reads.aborted) fail(reads.reason as Error); reads.addEventListener('abort', () => { fail(reads.reason as Error); }); })) as never);
  const started = Date.now();
  expect(await rain(() => 0, client)).toMatchObject({ mm_partial: 0, hours_not_read: 7 });
  expect(Date.now() - started).toBeLessThan(4_500);
  await expect(rain(() => 0, client, { ...night, signal: AbortSignal.abort() })).rejects.toThrow();
});
