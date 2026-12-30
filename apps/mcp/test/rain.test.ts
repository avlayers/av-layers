import { expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { RollbackHistory } from '@av/client/rollback';
import { retainedProfileBuild } from '~tests/client-point-fixture';
import type { Api } from '../src/runs.ts';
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
function api(rate: Rate, retained = [row(0, 'now'), row(-6, 'short'), row(-12, 'long'), row(-18, 'older')], extra: { rolledBackFrom?: readonly string[]; rollbacks?: RollbackHistory } = {}) {
  const earlier = frames(rate, -11, 12), sample = vi.fn(async (_: PinnedBuild, { frames: ids }: { frames?: 'all' | readonly string[] }) => ({ frames: earlier.filter(frame => ids!.includes(frame.id)) }));
  const latest = vi.fn(async () => ({ ...build, retained, ...(extra.rolledBackFrom ? { rolledBackFrom: extra.rolledBackFrom } : {}) }));
  const run = vi.fn(async (_: string, buildId: string) => ({ ...build, manifest: { ...build.manifest, buildId, frames: earlier } }));
  const client = {
    latest, run, sample,
    ...(extra.rollbacks ? { isWithdrawn: (model: string, id: string) => extra.rollbacks!.isWithdrawn(model, id) } : {})
  } as unknown as Api;
  return { client, latest, run, sample };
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
  const soon = AbortSignal.timeout(1);
  const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(soon);
  expect(await rain(() => 0, client)).toMatchObject({ mm_partial: 0, hours_not_read: 7 });
  expect(deadline).toHaveBeenCalledWith(3_000);
  await expect(rain(() => 0, client, { ...night, signal: AbortSignal.abort() })).rejects.toThrow();
});

it('excludes displaced and withdrawn earlier runs without opening them, uses eligible substitutes, and rechecks before committing', async () => {
  const partial = { from: '18:00', to: '07:00', mm_partial: 0, hours_not_read: 7 };
  // Reproduction: pinned build with displaced retained `long` at -12 h and no substitute reports partial rain without opening `long`.
  const noSub = api(hour => hour <= 0 ? 2 : 50, [row(0, 'now'), row(-6, 'short'), row(-12, 'long')], { rolledBackFrom: ['long'] });
  expect(await rain(() => 0, noSub.client)).toEqual(partial);
  expect(noSub.run).not.toHaveBeenCalled();

  // With a second eligible candidate (`older` at -18 h), selects it without opening displaced `long`.
  const withSub = api(hour => hour <= 0 ? 2 : 50, [row(0, 'now'), row(-6, 'short'), row(-12, 'long'), row(-18, 'older')], { rolledBackFrom: ['long'] });
  expect(await rain(() => 0, withSub.client)).toEqual({ from: '18:00', to: '07:00', mm: 14, from_run: 'older' });
  expect(withSub.run.mock.calls.map(call => call[1])).toEqual(['older']);

  // Same-cycle alternative: later build displaced, earlier same-cycle build selected.
  const sameCycle = api(hour => hour <= 0 ? 2 : 50, [
    row(0, 'now'),
    { ...row(-12, 'long-v2'), expiresAt: new Date(cycle + 50 * HOUR).toISOString() },
    row(-12, 'long-v1')
  ], { rolledBackFrom: ['long-v2'] });
  expect(await rain(() => 0, sameCycle.client)).toEqual({ from: '18:00', to: '07:00', mm: 14, from_run: 'long-v1' });
  expect(sameCycle.run.mock.calls.map(call => call[1])).toEqual(['long-v1']);

  // Discovery during pending `sample` rejects the withdrawn run before committing.
  const duringSample = new RollbackHistory();
  const mid = api(hour => hour <= 0 ? 2 : 50, [row(0, 'now'), row(-12, 'long')], { rollbacks: duringSample });
  mid.sample.mockImplementationOnce(async (_b, { frames: ids }) => {
    duringSample.observe({ model: build.manifest.model, latestBuildId: build.manifest.buildId, rolledBackFrom: ['long'], activation: [1, 2] }, night.now);
    return { frames: frames(hour => hour <= 0 ? 2 : 50, -11, 12).filter(frame => ids!.includes(frame.id)) };
  });
  expect(await rain(() => 0, mid.client)).toEqual(partial);

  // Discovery during pending `run` stops before calling `sample`.
  const duringRun = new RollbackHistory();
  const midRun = api(hour => hour <= 0 ? 2 : 50, [row(0, 'now'), row(-12, 'long')], { rollbacks: duringRun });
  midRun.run.mockImplementationOnce(async (_m, buildId) => {
    duringRun.observe({ model: build.manifest.model, latestBuildId: build.manifest.buildId, rolledBackFrom: ['long'], activation: [1, 2] }, night.now);
    return { ...build, manifest: { ...build.manifest, buildId, frames: frames(() => 2, -11, 12) } };
  });
  expect(await rain(() => 0, midRun.client)).toEqual(partial);
  expect(midRun.sample).not.toHaveBeenCalled();

  // Unrelated model withdrawal does not block GFS, and valid ordered restoration recovers against delayed stale discovery.
  const ordered = new RollbackHistory();
  ordered.observe({ model: 'icon', latestBuildId: 'other', rolledBackFrom: ['long'], activation: [1, 2] }, night.now);
  ordered.observe({ model: build.manifest.model, latestBuildId: build.manifest.buildId, rolledBackFrom: ['long'], activation: [1, 2] }, night.now);
  ordered.observe({ model: build.manifest.model, latestBuildId: 'long', rolledBackFrom: [build.manifest.buildId], activation: [1, 3] }, night.now);
  ordered.observe({ model: build.manifest.model, latestBuildId: build.manifest.buildId, rolledBackFrom: ['long'], activation: [1, 2] }, night.now);
  const restored = api(hour => hour <= 0 ? 2 : 50, [row(0, 'now'), row(-12, 'long')], { rolledBackFrom: ['long'], rollbacks: ordered });
  expect(await rain(() => 0, restored.client)).toEqual({ from: '18:00', to: '07:00', mm: 14, from_run: 'long' });
});
