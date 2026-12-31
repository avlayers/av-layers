import { expect, it } from 'vitest';
import annecy from '../../air/test/real/annecy.json' with { type: 'json' };
import type { SiteForecast } from './internal-meteo.ts';
import { crossingHeight, hourSampling, sampleHeight } from './windgram-sampling.ts';

const hour = (annecy as unknown as SiteForecast).hours[0]!;
const ground = hour.modelTerrainM!, [low, next] = hour.levels.filter(level => level.heightM! > ground) as [typeof hour.levels[number], typeof hour.levels[number]];

it('starts at the 2 m temperature and is linear between levels, with nothing outside them', () => {
  const { temperatureC } = hourSampling(hour);
  expect(sampleHeight(temperatureC, ground + 2)).toBe(hour.surface.temperatureC);
  expect(sampleHeight(temperatureC, low.heightM!)).toBe(low.temperatureC);
  expect(sampleHeight(temperatureC, (low.heightM! + next.heightM!) / 2)).toBeCloseTo((low.temperatureC! + next.temperatureC!) / 2, 9);
  expect(sampleHeight(temperatureC, ground + 1)).toBeNull();
  expect(sampleHeight(temperatureC, 1e5)).toBeNull();
});

it('is unknown across a level without a height, and keeps the levels beside it', () => {
  const gap = { ...hour, levels: hour.levels.map(level => level === next ? { ...level, heightM: null } : level) };
  const above = hour.levels[hour.levels.indexOf(next) + 1]!, { temperatureC } = hourSampling(gap);
  expect(sampleHeight(temperatureC, low.heightM!)).toBe(low.temperatureC);
  expect(sampleHeight(temperatureC, next.heightM!)).toBeNull();
  expect(sampleHeight(temperatureC, above.heightM!)).toBe(above.temperatureC);
});

it('finds the height of a value between two levels', () => {
  expect(crossingHeight({ altitudeM: 1000, value: 80 }, { altitudeM: 1200, value: 90 }, 83)).toBeCloseTo(1060, 9);
});
