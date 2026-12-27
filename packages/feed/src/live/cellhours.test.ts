import { expect, it, vi } from 'vitest';
import type { ApiClient } from '@av/client';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NOW, PLACE } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import { blank, ready, unserved, valueOf } from '../reading.ts';
import { createCellHours } from './cellhours.ts';
import { RequestCache } from './requests.ts';
import { runFrom, type LiveRun } from './runs/run.ts';
import type { Weeks } from './weeks.ts';

const VIENNA = clockAt('Europe/Vienna', NOW);
/** An hour after the last one of the maps. */
const LATER = CYCLE + 100 * HOUR;
/** Cells of a quarter degree. */
const RUN = runFrom(buildOf({ model: 'gfs', id: 'gfs', cycle: CYCLE, hours: firstHours(150), shown: 72 }), () => NOW);
const NOWHERE = { status: 'outside-domain', value: null };

interface World {
  readonly run?: LiveRun;
  readonly day?: Weeks['day'];
  /** The model excludes the place. */
  readonly isOutside?: boolean;
}
function cellsOf({ run = RUN, day = vi.fn(), isOutside = false }: World = {}) {
  const profile = vi.fn(async (_: unknown, { frames }: Parameters<ApiClient['profile']>[1]) => {
    const answers = (frames as readonly string[]).map(id => frameOf(id));
    return { frames: isOutside ? answers.map(one => ({ ...one, layers: { 'sfc-temp-c': NOWHERE } })) : answers };
  });
  const leaveOut = vi.fn();
  const hoursAt = createCellHours({
    api: { profile } as unknown as ApiClient,
    requests: new RequestCache(),
    runs: { chain: () => ready([run]), leaveOut },
    weeks: { day },
    clockOf: () => VIENNA
  });
  const read = (...places: readonly LatLon[]) => {
    const hourAt = hoursAt(places, LATER, { model: null }, () => {});
    return places.map(hourAt);
  };
  return { read, profile, leaveOut };
}

it('loads a cell of the model once for all launches in it, at its centre, with the frames of the hour only', async () => {
  const { read, profile } = cellsOf();
  const places = [PLACE, { lat: 47.05, lon: 11.2 }, { lat: 47.3, lon: 11.3 }];
  read(...places);
  await until(() => {
    expect(read(...places).map(hour => valueOf(hour)?.validAt)).toEqual([LATER, LATER, LATER]);
  });
  expect(profile.mock.calls.map(([, { lat, lon, frames }]) => [lat, lon, frames])).toEqual([
    [47, 11.25, ['f100']],
    [47.25, 11.25, ['f100']]
  ]);
});
it('leaves out the last places if they are in too many cells', () => {
  const { read, profile } = cellsOf();
  const row = Array.from({ length: 130 }, (_, i) => ({ lat: 47, lon: i / 4 }));
  const states = read(...row).map(({ state }) => state);
  expect(states.lastIndexOf('loading') + 1).toBe(states.indexOf('blank'));
  expect(read(...row).at(-1)).toEqual(unserved('map-days'));
  expect(profile.mock.calls.length).toBeLessThanOrEqual(states.indexOf('blank'));
});
it('has the forecast of a saved area without a request', () => {
  const saved = { gust: 4 } as Hour;
  const day = vi.fn(() => ready({ at: () => saved, run: () => null }));
  const { read, profile } = cellsOf({ run: { ...RUN, isStored: true }, day });
  expect([read(PLACE), profile.mock.calls.length]).toEqual([[ready(saved)], 0]);
});
it('is blank after the end of the run, and reports a place that the model excludes', async () => {
  expect(
    cellsOf({ run: { ...RUN, build: buildOf({ model: 'gfs', id: 'short', cycle: CYCLE, hours: [1, 2] }) } }).read(PLACE)
  ).toEqual([blank('outside')]);
  const { read, leaveOut } = cellsOf({ isOutside: true });
  read(PLACE);
  await until(() => {
    expect(leaveOut).toHaveBeenCalledWith(RUN, PLACE);
  });
});
