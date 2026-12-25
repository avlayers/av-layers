import { expect, it, vi } from 'vitest';
import type { Box, Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { slope } from '../../../pilot/test/noon.ts';
import type { Standing } from '../feed.ts';
import { blank, LOADING, ready, unserved, type Reading } from '../reading.ts';
import { createLaunchHours } from './launches.ts';
import type { Maps } from './maps/index.ts';
import type { Places } from './places/index.ts';

const BEST = { model: null };
const VIEW: Box = [195_000, 129_000, 196_000, 130_000];
const spotAt = (id: string, lat: number, more: Partial<Spot> = {}): Spot => slope({ id, lat, lon: 11, ...more });
/** Two launches of one run, and one that a finer run covers. */
const [low, high, fine] = [spotAt('low', 47.1), spotAt('high', 47.2), spotAt('fine', 46.4)];
const runAt = ({ lat }: Standing): string => (lat < 47 ? 'arome' : 'icon-eu');
/** The hour a run gives: its name in the place of numbers. */
const hourOf = (run: string): Hour => ({ run }) as unknown as Hour;

interface World {
  /** What a run answers for a group of places. */
  readonly answer?: (run: string) => Reading<(place: Standing) => Hour | null | undefined>;
  readonly frame?: (place: Standing) => Reading<{ readonly name: string }>;
}
function hoursOver(all: readonly Spot[], { answer = run => ready(() => hourOf(run)), frame }: World = {}) {
  const hours = vi.fn(({ frame: { name } }: Parameters<Maps['hours']>[0]) => answer(name));
  const maps = { frameAt: frame ?? ((place: Standing) => ready({ name: runAt(place) })), hours } as unknown as Maps;
  const places = { launches: () => ready(all), lost: () => all.filter(({ alt }) => alt < 0) } as unknown as Places;
  return { ...createLaunchHours(places, () => maps), hours };
}
const byId = (reading: Reading<ReadonlyMap<string, Hour | null>>) =>
  reading.state === 'ready' ? Object.fromEntries(reading.value) : reading;

it('reads every launch of a view from the run its own page reads, and each run once', () => {
  const { launchHours, hours } = hoursOver([low, high, fine]);
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({
    low: hourOf('icon-eu'),
    high: hourOf('icon-eu'),
    fine: hourOf('arome')
  });
  expect(hours.mock.calls.map(([{ box, places, isFine }]) => [box, places.length, isFine])).toEqual([
    [VIEW, 2, false],
    [VIEW, 1, false]
  ]);
});
it('shows what is here while another run is on its way, and null where nobody has an hour', () => {
  const { launchHours } = hoursOver([low, high, fine], {
    answer: run => (run === 'arome' ? LOADING : ready(({ lat }) => (lat === high.lat ? null : hourOf(run))))
  });
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({ low: hourOf('icon-eu'), high: null });
  expect(hoursOver([low], { answer: () => LOADING }).launchHours(VIEW, 7, BEST)).toBe(LOADING);
  const none = hoursOver([low], { frame: () => unserved('map-days') });
  expect(byId(none.launchHours(VIEW, 7, BEST))).toEqual({ low: null });
  expect(byId(hoursOver([]).launchHours(VIEW, 7, BEST))).toEqual({});
});
it('reads a list in squares, out of the finest tiles, and keeps its order', () => {
  const far = spotAt('far', 47.1, { lon: 30 });
  const { hoursAt, hours } = hoursOver([], {
    answer: run => ready(({ lon }) => (lon === 30 ? undefined : hourOf(run)))
  });
  expect(hoursAt([fine, far, low], 7, BEST)).toEqual(ready([hourOf('arome'), undefined, hourOf('icon-eu')]));
  expect(hours.mock.calls.map(([{ places, isFine }]) => [places.length, isFine])).toEqual([
    [1, true],
    [1, true],
    [1, true]
  ]);
  expect(hoursOver([], { frame: () => blank('outside') }).hoursAt([low, high], 7, BEST)).toEqual(blank('outside'));
  expect(hoursOver([]).hoursAt([], 7, BEST)).toEqual(ready([]));
});
