/** XC estimates at a moment that no run of the chain has (#2435). */
import { expect, it, vi } from 'vitest';
import { createPreparationBudget } from '@av/client';
import { buildOf, CYCLE, firstHours, HOUR, NOW, PLACE } from '../../../test/served.ts';
import { clockAt } from '../../clock.ts';
import { blank, LOADING, ready, unserved, type Reading } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import type { Runs } from '../runs/index.ts';
import { runFrom } from '../runs/run.ts';
import { createXcRoutes } from './routes.ts';
import type { XcServer } from './tiles.ts';

const RUN = runFrom(buildOf({ model: 'icon-d2', id: 'd2-1', cycle: CYCLE, hours: firstHours(48) }), () => NOW);
/** A run with the moment, whose map ends before it. */
const UNSHOWN = runFrom(
  buildOf({ model: 'icon-d2', id: 'd2-2', cycle: CYCLE, hours: firstHours(72), shown: 48 }),
  () => NOW
);
const server = { budget: createPreparationBudget(1024), now: () => NOW } as unknown as XcServer;
/** The estimates with a chain of the first run, then `later`, the state of the runs that follow it. */
const routesWith = (later?: Reading<never>, run = RUN) =>
  createXcRoutes({
    server,
    requests: new RequestCache(),
    clockOf: () => clockAt('Europe/Vienna', NOW),
    isOnline: () => true,
    runs: { chain: () => ready([run], later) } as unknown as Runs,
    fetchEstimate: vi.fn()
  });

it('waits for a later run that may have the moment, or reports its failure, past the first run', () => {
  const after = CYCLE + 60 * HOUR;
  const origin = { ...PLACE, alt: 1200 };
  expect(routesWith()(origin, after, 'pg-sport', { model: null })).toEqual(blank('outside'));
  for (const later of [LOADING, blank('failed')])
    expect(routesWith(later)(origin, after, 'pg-sport', { model: null })).toEqual(later);
});
it('tells of the end of the map only once no later run may have the moment', () => {
  const after = CYCLE + 60 * HOUR;
  const origin = { ...PLACE, alt: 1200 };
  expect(routesWith(undefined, UNSHOWN)(origin, after, 'pg-sport', { model: null })).toEqual(unserved('map-days'));
  for (const later of [LOADING, blank('failed')])
    expect(routesWith(later, UNSHOWN)(origin, after, 'pg-sport', { model: null })).toEqual(later);
});
