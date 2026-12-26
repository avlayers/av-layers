import { expect, it } from 'vitest';
import { kmh } from '@av/pilot';
import type { Hour } from '@av/sky';
import { noon } from '../../../../packages/pilot/test/noon.ts';
import { joined } from './launchhours.ts';

it('waits for the wind at a known landing, and knows if there is none', () => {
  const hour = noon();
  const above = (below: Hour | null | undefined) => joined(hour, { alt: 1000, hour: below });
  expect([above(undefined), above(null)]).toEqual([{ hour: undefined }, { hour, landing: null }]);
  const wind = { u: kmh(18), v: 0 };
  const levels = hour.levels.map(level => ({ ...level, ...wind }));
  expect(above({ ...hour, ...wind, levels }).landing).toBeCloseTo(kmh(18));
  expect([joined(hour, undefined), joined(null, { alt: 1000, hour: undefined })]).toEqual([{ hour }, { hour: null }]);
});
