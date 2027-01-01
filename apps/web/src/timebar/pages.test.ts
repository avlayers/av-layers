import { expect, it } from 'vitest';
import { NO_BAR } from '@av/state';
import { liftStep } from '@av/tokens';
import { same } from './pages.ts';

it('repaints when a small change crosses a lift colour or the edge of a hill', () => {
  const hour = { ...NO_BAR, height: 0.6, climb: 2.44 };
  expect(liftStep(hour.climb)).not.toBe(liftStep(2.46));
  expect(same([hour], [{ ...hour, climb: 2.46 }])).toBe(false);
  expect(same([NO_BAR], [{ ...NO_BAR, climb: 0 }])).toBe(false);
  expect(same([NO_BAR], [{ ...NO_BAR, height: 0.003 }])).toBe(false);
  expect(same([hour], [{ ...hour }])).toBe(true);
});
