import { WIND_HEIGHTS } from '@av/contracts/wind-data';
import { describe, expect, it } from 'vitest';
import { bracket } from './route-winds';

describe('route winds', () => {
  it('reads between the published heights and nothing above the highest', () => {
    expect(bracket(300)).toEqual({ low: 250, high: 500, t: 0.2 });
    expect(bracket(WIND_HEIGHTS.at(-1)!)).toMatchObject({ high: WIND_HEIGHTS.at(-1) });
    expect(bracket(WIND_HEIGHTS.at(-1)! + 1)).toBeNull();
  });
});
