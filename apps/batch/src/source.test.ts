import { expect, it } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { sourceIntervalHours } from '@av/contracts';
import { pinnedSourcePrefix, sourceCycle, sourceModelId, sourceWindowStart } from './source.js';

const model = { modelId: 'av-wrf', upstream: { modelId: 'pilot-source' } };
const cycle = '2026-11-13T00:00:00Z', prefix = 'upstream/pilot-source/20261113/00/';

it('binds an upstream receipt to its configured source independently of the public model', () => {
  expect(sourceModelId(model)).toBe('pilot-source');
  expect(sourceModelId({ modelId: 'gfs', upstream: {} })).toBe('gfs');
  expect(pinnedSourcePrefix(model, cycle, `${prefix}_ready.json`)).toBe(prefix);
  for (const key of [`upstream/av-wrf/20261113/00/_ready.json`, `upstream/other/20261113/00/_ready.json`, `${prefix}../_ready.json`]) {
    expect(() => pinnedSourcePrefix(model, cycle, key)).toThrow('must identify the model cycle');
  }
});

it('admits a Virginia WRF 12Z cycle and rejects 00Z', () => {
  const hours = getProduct('wrf-va-1km')!.forecast.cycleHoursUtc;
  expect(sourceCycle('2026-11-17T12:00:00Z', hours)).toBe('2026-11-17T12:00:00.000Z');
  expect(() => sourceCycle('2026-11-17T00:00:00Z', hours)).toThrow('exact ISO UTC');
});

it.each(['../source', '', 'a/b', null, 1])('rejects unsafe configured source identity %j', modelId => {
  expect(() => sourceModelId({ ...model, upstream: { modelId } })).toThrow();
});

it.each([
  [72, 66, 71], [75, 72, null], [78, 72, 75], [81, 78, null], [84, 78, 81],
  [117, 114, null], [120, 114, 117], [123, 120, null], [126, 120, 123], [129, 126, null]
])('reads GFS hour %i from the 3 h window starting at %i with companion %s once 3 h means start at 75', (hour, start, companion) => {
  // GFS resets its statistics every 6 h; past fromHour each frame is a 3 h mean, so f78 subtracts f75 and f81 is read directly.
  const forecast = { intervalHours: 1, intervalChange: { fromHour: 75, hours: 3 }, statisticsResetHours: 6 };
  const end = hour - sourceIntervalHours(forecast, hour);
  expect(sourceWindowStart(forecast, hour)).toBe(start);
  expect(start === end ? null : end).toBe(companion);
});
