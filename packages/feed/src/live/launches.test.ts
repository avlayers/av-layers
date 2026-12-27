import { expect, it, vi } from 'vitest';
import { bareSpot, type Box, type Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { slope } from '../../../pilot/test/noon.ts';
import type { Standing } from '../feed.ts';
import { blank, lackOf, LOADING, ready, unserved, type Reading } from '../reading.ts';
import { createLaunchHours } from './launches.ts';
import type { Maps } from './maps/index.ts';
import type { PlaceHours } from './placehours.ts';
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
  /** The hours like on the page of a place. */
  readonly single?: Partial<PlaceHours>;
}
const MANY: PlaceHours = { areFew: () => false, hoursAt: ({ places }) => places.map(() => blank('outside')) };
function hoursOver(all: readonly Spot[], { answer = run => ready(() => hourOf(run)), frame, single }: World = {}) {
  const hours = vi.fn(({ frame: { name } }: Parameters<Maps['hours']>[0]) => answer(name));
  const maps = { frameAt: frame ?? ((place: Standing) => ready({ name: runAt(place) })), hours } as unknown as Maps;
  const places = { launches: () => ready(all), isLost: ({ id }: Spot) => id === 'lost' } as unknown as Places;
  return { ...createLaunchHours(places, { maps: () => maps, single: { ...MANY, ...single } }), hours };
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
it('reads the hours after the last map like on the pages, the middle of the map first', () => {
  const frame = (place: Standing) => (place.lat < 47 ? ready({ name: 'arome' }) : unserved('map-days'));
  const page = vi.fn<PlaceHours['hoursAt']>(({ places }) =>
    places.map(({ lat }) => ready(lat === high.lat ? null : hourOf('page')))
  );
  const { launchHours, hoursAt } = hoursOver([low, high, fine], { frame, single: { hoursAt: page } });
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({ low: hourOf('page'), high: null, fine: hourOf('arome') });
  expect(hoursAt([high, fine, low], 7, BEST)).toEqual(ready([null, hourOf('arome'), hourOf('page')]));
  const away = ({ at: [x, y] }: Spot): number => Math.hypot(x - 195_500, y - 129_500);
  const nearestFirst = [low, high].toSorted((a, b) => away(a) - away(b));
  expect(page.mock.calls.map(([{ places }]) => places)).toEqual([nearestFirst, [high, low]]);
});
it('reads a few launches like their pages, without tiles', () => {
  const single: PlaceHours = { areFew: () => true, hoursAt: ({ places }) => places.map(() => ready(hourOf('page'))) };
  const { launchHours, hours } = hoursOver([low, fine], { single });
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({ low: hourOf('page'), fine: hourOf('page') });
  expect(hours).not.toHaveBeenCalled();
});
it('has the last known hour of a launch until the one for another view has loaded', () => {
  let isLoaded = true;
  const { launchHours, hoursAt } = hoursOver([low], {
    answer: run => (isLoaded ? ready(() => hourOf(run)) : LOADING)
  });
  launchHours(VIEW, 7, BEST);
  isLoaded = false;
  const beside = launchHours([194_000, 129_000, 196_000, 130_000], 7, BEST);
  expect([byId(beside), lackOf(beside)]).toEqual([{ low: hourOf('icon-eu') }, LOADING]);
  expect(hoursAt([low], 7, BEST)).toEqual(ready([hourOf('icon-eu')], LOADING));
  expect(launchHours(VIEW, 8, BEST)).toBe(LOADING);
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
it('needs the height of a launch, but not its wind directions', () => {
  const listed = bareSpot(spotAt('listed', 47.3));
  const [soon, lost] = ['soon', 'lost'].map(id => bareSpot({ ...spotAt(id, 47.4), alt: 0 })) as [Spot, Spot];
  const { launchHours } = hoursOver([low, listed, soon, lost]);
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({
    low: hourOf('icon-eu'),
    listed: hourOf('icon-eu'),
    lost: null
  });
  expect(byId(hoursOver([soon, lost]).launchHours(VIEW, 7, BEST))).toEqual({ lost: null });
});
it('reads a long list in squares of 75 km, because a wide view has averaged values', () => {
  const { hoursAt, hours } = hoursOver([]);
  hoursAt(
    [12.1, 12.2, 13.1].map(lon => spotAt(`at ${lon}`, 47.1, { lon })),
    7,
    BEST
  );
  expect(hours.mock.calls.map(([{ places }]) => places.length)).toEqual([2, 1]);
});
it('returns a list in its order, without the places that are still loading', () => {
  const far = spotAt('far', 47.1, { lon: 30 });
  const { hoursAt, hours } = hoursOver([], {
    answer: run => ready(({ lon }) => (lon === 30 ? undefined : hourOf(run)))
  });
  expect(hoursAt([fine, far, low], 7, BEST)).toEqual(ready([hourOf('arome'), undefined, hourOf('icon-eu')], LOADING));
  expect(hours.mock.calls.map(([{ places }]) => places.length)).toEqual([1, 1, 1]);
  expect(hoursOver([], { frame: () => blank('outside') }).hoursAt([low, high], 7, BEST)).toEqual(blank('outside'));
  expect(hoursOver([]).hoursAt([], 7, BEST)).toEqual(ready([]));
});
