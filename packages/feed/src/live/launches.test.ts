import { expect, it, vi } from 'vitest';
import { bareSpot, type Box, type Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { slope } from '../../../pilot/test/noon.ts';
import type { Standing } from '../feed.ts';
import { blank, lackOf, LOADING, ready, unserved, type Reading } from '../reading.ts';
import { createLaunchHours } from './launches.ts';
import type { Maps } from './maps/index.ts';
import type { Places } from './places/index.ts';

const BEST = { model: null };
const VIEW: Box = [195_000, 129_000, 196_000, 130_000];
const spotAt = (id: string, lat: number, more: Partial<Spot> = {}): Spot => slope({ id, lat, lon: 11, ...more });
/** Two launches of one run, and one in the area of a finer run. */
const [low, high, fine] = [spotAt('low', 47.1), spotAt('high', 47.2), spotAt('fine', 46.4)];
const runAt = ({ lat }: Standing): string => (lat < 47 ? 'arome' : 'icon-eu');
/** An hour with the name of its run, in place of values. */
const hourOf = (run: string): Hour => ({ run }) as unknown as Hour;

interface World {
  /** The response of a run for a group of places. */
  readonly answer?: (run: string) => Reading<(place: Standing) => Hour | null | undefined>;
  readonly frame?: (place: Standing) => Reading<{ readonly name: string }>;
}
function hoursOver(all: readonly Spot[], { answer = run => ready(() => hourOf(run)), frame }: World = {}) {
  const hours = vi.fn(({ frame: { name } }: Parameters<Maps['hours']>[0]) => answer(name));
  const maps = { frameAt: frame ?? ((place: Standing) => ready({ name: runAt(place) })), hours } as unknown as Maps;
  const places = { launches: () => ready(all), lost: () => all.filter(({ id }) => id === 'lost') } as unknown as Places;
  return { ...createLaunchHours(places, () => maps), hours };
}
const byId = (reading: Reading<ReadonlyMap<string, Hour | null>>) =>
  reading.state === 'ready' ? Object.fromEntries(reading.value) : reading;

it('reads every launch from the run of its own forecast, and each run once', () => {
  const { launchHours, hours } = hoursOver([low, high, fine]);
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({
    low: hourOf('icon-eu'),
    high: hourOf('icon-eu'),
    fine: hourOf('arome')
  });
  expect(hours.mock.calls.map(([{ box, places }]) => [box, places.length])).toEqual([
    [VIEW, 2],
    [VIEW, 1]
  ]);
});
it('returns loaded launches while another run is loading, and null without a forecast', () => {
  const { launchHours } = hoursOver([low, high, fine], {
    answer: run => (run === 'arome' ? LOADING : ready(({ lat }) => (lat === high.lat ? null : hourOf(run))))
  });
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({ low: hourOf('icon-eu'), high: null });
  expect(hoursOver([low], { answer: () => LOADING }).launchHours(VIEW, 7, BEST)).toBe(LOADING);
  const none = hoursOver([low], { frame: () => unserved('map-days') });
  expect(byId(none.launchHours(VIEW, 7, BEST))).toEqual({ low: null });
  expect(byId(hoursOver([]).launchHours(VIEW, 7, BEST))).toEqual({});
});
it('has the state of missing hours, but not of places outside of every model', () => {
  const lackOver = (all: readonly Spot[], world: World) => {
    const { launchHours, hoursAt } = hoursOver(all, world);
    return [launchHours(VIEW, 7, BEST), hoursAt(all, 7, BEST)].map(lackOf);
  };
  const failed = (run: string) => (run === 'arome' ? blank('failed') : LOADING);
  expect(lackOver([low, fine], { answer: failed })).toEqual([blank('failed'), blank('failed')]);
  const partly = (run: string) => ready(() => hourOf(run), blank('failed'));
  expect(lackOver([low], { answer: partly })).toEqual([blank('failed'), blank('failed')]);
  const frame = (place: Standing) => (place.lat < 47 ? blank('outside') : ready({ name: 'icon-eu' }));
  expect(lackOver([low, fine], { frame })).toEqual([null, null]);
});
it('waits for the ground of a launch, and gives none to one that has no ground', () => {
  const [bare, lost] = [bareSpot(spotAt('bare', 47.3)), bareSpot(spotAt('lost', 47.4))];
  const { launchHours, hours } = hoursOver([low, bare, lost]);
  const found = byId(launchHours(VIEW, 7, BEST));
  expect([found, hours.mock.lastCall![0].places.length]).toEqual([{ lost: null, low: hourOf('icon-eu') }, 1]);
  expect(byId(hoursOver([bare, lost]).launchHours(VIEW, 7, BEST))).toEqual({ lost: null });
});
it('reads places that are more than 75 km apart one by one, because a wide view has averaged winds', () => {
  const { hoursAt, hours } = hoursOver([]);
  const near = spotAt('near', 47.12);
  const south = spotAt('south', 47.1, { lon: 12.2 });
  hoursAt([low, near, south], 7, BEST);
  expect(hours.mock.calls.map(([{ places }]) => places.length)).toEqual([2, 1]);
});
it('reads a list in squares, in the order of the list', () => {
  const far = spotAt('far', 47.1, { lon: 30 });
  const { hoursAt, hours } = hoursOver([], {
    answer: run => ready(({ lon }) => (lon === 30 ? undefined : hourOf(run)))
  });
  expect(hoursAt([fine, far, low], 7, BEST)).toEqual(ready([hourOf('arome'), undefined, hourOf('icon-eu')], LOADING));
  expect(hours.mock.calls.map(([{ places }]) => places.length)).toEqual([1, 1, 1]);
  expect(hoursOver([], { frame: () => blank('outside') }).hoursAt([low, high], 7, BEST)).toEqual(blank('outside'));
  expect(hoursOver([]).hoursAt([], 7, BEST)).toEqual(ready([]));
});
