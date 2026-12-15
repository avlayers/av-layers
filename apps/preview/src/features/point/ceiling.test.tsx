import { expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import type { PointCardValues } from '@av/client';
import { Ceiling } from './point-widgets';

it('subtracts the launch before rounding and keeps the terrain details in MSL', () => {
  const card = { liftMslM: 1025, liftAglM: 28, modelGroundM: 992 } as PointCardValues;
  const height = (reference: 'agl' | 'msl', units: 'metric' | 'imperial', launch?: number) =>
    renderToString(<Ceiling id="test-height" values={card} units={units} launch={launch} ground={997} reference={reference} select={() => {}} />);
  expect(height('agl', 'metric', 1025)).not.toContain('↑ Launch');
  const low = height('agl', 'metric', 1070);
  for (const part of ['−45 m', '↓ Launch', 'Launch 1,070 m MSL', 'Ground 997 m MSL', 'Model ground 992 m MSL']) expect(low).toContain(part);
  expect(height('msl', 'metric', 1070)).toContain('↓ MSL');
  expect(height('agl', 'metric')).toContain('28 m');
  expect(height('agl', 'imperial', 1070)).toContain('−148 ft');
});
