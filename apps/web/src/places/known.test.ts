import { expect, it } from 'vitest';
import { bareSpot } from '@av/pilot';
import { register, spotById } from './known.ts';

it('bounds the opened spot cache so oldest entries are evicted', () => {
  for (let i = 0; i < 210; i++) {
    register(
      bareSpot({
        id: `known-test-${i}`,
        name: `Spot ${i}`,
        area: '',
        lat: 47 + i * 0.001,
        lon: 11,
        kind: 'pin'
      })
    );
  }
  expect(spotById('known-test-0')).toBeNull();
  expect(spotById('known-test-209')?.id).toBe('known-test-209');
});
