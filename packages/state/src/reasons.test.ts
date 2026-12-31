import { expect, it } from 'vitest';
import { kmh, NO_CALL, type Check } from '@av/pilot';
import { reasonWithValue } from './reasons.ts';

it('names a reason with the value that failed', () => {
  const said = (one: Pick<Check, 'id' | 'reason' | 'value'>): string => {
    const failed: Check = { ...one, verdict: 'no' };
    return reasonWithValue({ ...failed, soft: false, checks: [{ id: 'light', verdict: 'ok', reason: null }, failed] });
  };
  expect([
    said({ id: 'gust', reason: 'gust', value: kmh(36.4) }),
    said({ id: 'wind', reason: 'wind', value: kmh(36.4) }),
    said({ id: 'cloud', reason: 'in-cloud', value: 1142 }),
    said({ id: 'sight', reason: 'sight', value: 3200 }),
    said({ id: 'storm', reason: 'storm' }),
    reasonWithValue(NO_CALL)
  ]).toEqual([
    'Gusts over limit, 37 km/h',
    'Wind over limit, 36 km/h',
    expect.stringMatching(/^In cloud, 1140\sm MSL$/),
    'Low visibility, 3 km',
    'Thunderstorm',
    'No forecast'
  ]);
});
