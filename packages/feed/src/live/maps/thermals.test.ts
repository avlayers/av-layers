import { expect, it } from 'vitest';
import { peakNetClimbMps } from '@av/contracts/units';
import { CLOUD_CUMULUS, CLOUD_SPREADS } from '@av/contracts/wind-data';
import { liftFrom, type Thermals } from './thermals.ts';

/** Lift up to 2,900 m over a ground at 1,500 m, with cumulus from 2,700 m. */
const SERVED: Thermals = {
  dry: () => ({ top: 2900, depth: 1400, isNone: false }),
  velocity: () => 1.4,
  base: () => 2700,
  tier: () => CLOUD_CUMULUS
};
const lift = (more: Partial<Thermals> = {}) => liftFrom({ ...SERVED, ...more })(47, 11);

it('ends at the base of cumulus', () => {
  expect(lift()).toMatchObject({
    top: 2700,
    climb: peakNetClimbMps(1.4),
    base: 2700,
    cloudTop: null,
    clouds: 'cumulus'
  });
  expect(lift({ dry: () => ({ top: 2600, depth: 1100, isNone: false }) }).top).toBe(2600);
  expect([lift({ tier: () => 0 }).top, lift({ base: () => null }).top]).toEqual([2900, 2900]);
});
it('is weaker under a low cloud base', () => {
  const low = lift({ base: () => 1700 });
  expect(low.top).toBe(1700);
  expect(low.climb).toBeLessThan(peakNetClimbMps(1.4)! - 0.2);
});
it('has the type of cloud from the API', () => {
  const kinds = [0, CLOUD_CUMULUS, CLOUD_SPREADS, null].map(tier => lift({ tier: () => tier }).clouds);
  expect(kinds).toEqual(['none', 'cumulus', 'spread', null]);
});
it('is null if it is not known, and none if the model has none', () => {
  const dry = { top: null, depth: null };
  expect(lift({ dry: () => ({ ...dry, isNone: true }) })).toMatchObject({ top: null, climb: 0 });
  expect(lift({ dry: () => ({ ...dry, isNone: false }) })).toMatchObject({ top: null, climb: null });
  expect(lift({ velocity: () => null })).toMatchObject({ top: 2700, climb: null });
});
