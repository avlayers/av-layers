import { expect, it } from 'vitest';
import { meteredNetwork } from './network';

const nav = (connection: object) => ({ connection }) as unknown as Navigator;

it('waits for the pilot on a constrained or cellular link only', () => {
  expect(meteredNetwork(nav({ type: 'cellular' }))).toBe(true);
  expect(meteredNetwork(nav({ saveData: true }))).toBe(true);
  expect(meteredNetwork(nav({ type: 'wifi', effectiveType: '4g' }))).toBe(false);
  expect(meteredNetwork(nav({}))).toBe(false);
});
