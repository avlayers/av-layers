import { expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { autoPicker, type Api } from '../src/forecast.ts';
import { daysRanked, type XcRun } from '../src/hours.ts';

/** Auto's answer by time: which run is the finest to map it. */
const { auto } = vi.hoisted(() => ({ auto: vi.fn<(ms: number) => unknown>() }));
vi.mock('@av/client', async original => ({ ...await original(), resolveAutoBuild: async (_: unknown, { validTimeMs }: { validTimeMs: number }) => { const build = auto(validTimeMs); return build ? { build } : null; } }));

const HOUR = 3_600_000, at = (time: string) => Date.parse(`2026-06-${time}:00Z`);
/** A run that maps every hour from `from` through `to`. */
const run = (model: string, from: string, to: string) => ({ manifest: { model, buildId: model, frames: Array.from({ length: (at(to) - at(from)) / HOUR + 1 }, (_, i) => ({ id: `f${i}`, validTime: new Date(at(from) + i * HOUR).toISOString() })) } }) as unknown as PinnedBuild;
const reaches = (build: PinnedBuild) => (ms: number) => ms <= Date.parse(build.manifest.frames.at(-1)!.validTime);
const picks = async (dates: string[], together = dates) => {
  const pick = autoPicker({} as Api, { lat: 46.5, lon: 10 }, new AbortController().signal, () => at('01T06:00'), together);
  return Promise.all(dates.map(async date => (await pick(date, 'UTC'))?.manifest.model));
};

it('reads days to compare from one model, which a day cut off by the end of the maps does not choose', async () => {
  const fine = run('ch1', '01T00:00', '02T09:00'), wide = run('ch2', '01T00:00', '04T00:00'), newer = run('gfs', '01T06:00', '04T14:00');
  auto.mockImplementation(ms => [fine, wide, newer].find(build => reaches(build)(ms)));
  const dates = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04'];
  expect(await picks(dates, [])).toEqual(['ch1', 'ch2', 'ch2', 'gfs']);
  expect(await picks(dates)).toEqual(['ch2', 'ch2', 'ch2', 'gfs']);
  // A last day it maps into the afternoon is its own; one of night hours alone is not.
  const longer = run('ch2', '01T00:00', '04T13:00');
  auto.mockImplementation(ms => [fine, longer, newer].find(build => reaches(build)(ms)));
  expect(await picks(dates)).toEqual(['ch2', 'ch2', 'ch2', 'ch2']);
  // One day alone is read in the finest.
  expect(await picks(dates.slice(0, 1))).toEqual(['ch1']);
  // Nothing maps a whole day: each keeps its own.
  auto.mockImplementation(ms => ms === at('04T13:00') ? newer : null);
  expect(await picks(['2026-06-04', '2026-06-05'].slice(0, 1), ['2026-06-04', '2026-06-05'])).toEqual(['gfs']);
});

it('ranks days on one model by score, then by good hours, without those that say nothing', () => {
  const day = (date: string, score: number, hours = 1, model = 'ch2', ended_by = 'daylight') => ({ date, model, xc: { score, good: { from: '', to: '', hours }, ended_by } as XcRun });
  expect(daysRanked([day('mon', 8, 2), day('tue', 9), day('wed', 8, 8), day('thu', 30, 9, 'gfs'), day('fri', 20, 6, 'ch2', 'hourly-forecast-ends'), day('sat', 0), { date: 'sun', model: 'ch2', xc: undefined }]))
    .toEqual({ days_ranked: ['tue', 'wed', 'mon'] });
  expect(daysRanked([day('mon', 0), day('tue', 0)])).toEqual({});
  // One asked day has nothing to be compared with.
  expect(daysRanked([day('mon', 8)])).toEqual({});
});
