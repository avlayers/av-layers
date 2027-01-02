import { expect, it, vi } from 'vitest';
import { deferred } from '~tests/client-fetch';
import { ForecastClient } from './server.ts';
import type { PinnedBuild } from '@av/client';
import { bareSpot, type Box, type Spot } from '@av/pilot';
import type { Hour } from '@av/air';
import { field, say, slope } from '../../../pilot/test/noon.ts';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NO_STORAGE, NOW, PLACE, valid } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import type { Standing } from '../feed.ts';
import { blank, known, lackOf, LOADING, ready, unserved, type Reading } from '../reading.ts';
import { createLaunchHours } from './launches.ts';
import type { LaunchFiles } from './launchfiles.ts';
import type { Maps } from './maps/index.ts';
import { createPlaceHours, type PlaceHours } from './placehours.ts';
import { RequestCache } from './requests.ts';
import { createRuns } from './runs/index.ts';
import type { Places } from './places/index.ts';

const BEST = { model: null };
const VIEW: Box = [195_000, 129_000, 196_000, 130_000];
const spotAt = (id: string, lat: number, more: Partial<Spot> = {}): Spot => slope({ id, lat, lon: 11, ...more });
/** Two launches of one run, and one in the area of a finer run. */
const [low, high, fine] = [spotAt('low', 47.1), spotAt('high', 47.2), spotAt('fine', 46.4)];
const runAt = ({ lat }: Standing): string => (lat < 47 ? 'arome' : 'icon-eu');
/** An hour with the name of its run, in place of values. */
const hourOf = (run: string): Hour => ({ run }) as unknown as Hour;

type AtPlace = (place: Standing) => Reading<Hour | null | undefined>;
interface World {
  /** The response of the map of a run. */
  readonly answer?: (run: string) => Reading<(place: Standing) => Hour | null | undefined>;
  readonly frame?: (place: Standing) => Reading<{ readonly name: string }>;
  /** The hour like on the page of a place, and whether the launches in view are few enough for it. */
  readonly page?: AtPlace;
  readonly areFew?: boolean;
  /** The hour from the file of a launch; null if that does not have it. */
  readonly file?: (place: Standing) => ReturnType<AtPlace> | null;
}
const PAGE: AtPlace = () => ready(hourOf('page'));
function hoursOver(
  all: readonly Spot[],
  { answer = run => ready(() => hourOf(run)), frame, page = PAGE, areFew = false, file = () => null }: World = {}
) {
  const hours = vi.fn(({ frame: { name } }: Parameters<Maps['hours']>[0]) => answer(name));
  const maps = { frameAt: frame ?? ((place: Standing) => ready({ name: runAt(place) })), hours } as unknown as Maps;
  const places = { launches: () => ready(all), isLost: ({ id }: Spot) => id === 'lost' } as unknown as Places;
  const hoursAt = vi.fn<PlaceHours['hoursAt']>(asked => asked.places.map(page));
  const files: LaunchFiles = { hoursAt: asked => asked.places.map(file), week: () => LOADING };
  const own = createLaunchHours(places, {
    requests: new RequestCache(),
    maps,
    files,
    single: { areFew: () => areFew, hoursAt }
  });
  return { ...own, hours, pages: hoursAt };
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
it('reads many launches from their files, and those without one from the tiles of the map', () => {
  const file = ({ lat }: Standing) => (lat === high.lat ? null : ready(hourOf('file')));
  const { launchHours, hours } = hoursOver([low, high, fine], { file });
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({
    low: hourOf('file'),
    high: hourOf('icon-eu'),
    fine: hourOf('file')
  });
  expect(hours.mock.calls.map(([{ places }]) => places.length)).toEqual([1]);
});
it('returns loaded launches while another run is loading, and null without a forecast', () => {
  const { launchHours } = hoursOver([low, high, fine], {
    answer: run => (run === 'arome' ? LOADING : ready(({ lat }) => (lat === high.lat ? null : hourOf(run))))
  });
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({ low: hourOf('icon-eu'), high: null });
  expect(hoursOver([low], { answer: () => LOADING }).launchHours(VIEW, 7, BEST)).toBe(LOADING);
  const none = hoursOver([low], { frame: () => unserved('map-days'), page: () => blank('outside') });
  expect(byId(none.launchHours(VIEW, 7, BEST))).toEqual({ low: null });
  expect(byId(hoursOver([]).launchHours(VIEW, 7, BEST))).toEqual({});
});
it('reads the hours after the last map like on the pages, the middle of the map first', () => {
  const frame = (place: Standing) => (place.lat < 47 ? ready({ name: 'arome' }) : unserved('map-days'));
  const page: AtPlace = ({ lat }) => ready(lat === high.lat ? null : hourOf('page'));
  const { launchHours, pages } = hoursOver([low, high, fine], { frame, page });
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({ low: hourOf('page'), high: null, fine: hourOf('arome') });
  const away = ({ at: [x, y] }: Spot): number => Math.hypot(x - 195_500, y - 129_500);
  const nearestFirst = [low, high].toSorted((a, b) => away(a) - away(b));
  expect(pages.mock.calls.map(([{ places }]) => places)).toEqual([nearestFirst]);
});
it('reads a few launches, and every list, like their pages, without tiles', () => {
  const { launchHours, hoursAt, hours, pages } = hoursOver([low, fine], { areFew: true });
  expect(byId(launchHours(VIEW, 7, BEST))).toEqual({ low: hourOf('page'), fine: hourOf('page') });
  expect(hoursAt([fine, low], 7, BEST)).toEqual(ready([hourOf('page'), hourOf('page')]));
  expect(pages.mock.calls.map(([, onMap]) => onMap)).toEqual([true, undefined]);
  expect(hours).not.toHaveBeenCalled();
});
it('has the last known hour of a launch until the one for another view has loaded', () => {
  let isLoaded = true;
  const { launchHours, hoursAt } = hoursOver([low], {
    answer: run => (isLoaded ? ready(() => hourOf(run)) : LOADING),
    page: () => LOADING
  });
  launchHours(VIEW, 7, BEST);
  isLoaded = false;
  const beside = launchHours([194_000, 129_000, 196_000, 130_000], 7, BEST);
  expect([byId(beside), lackOf(beside)]).toEqual([{ low: hourOf('icon-eu') }, LOADING]);
  expect(hoursAt([low], 7, BEST)).toEqual(ready([hourOf('icon-eu')], LOADING));
  expect(launchHours(VIEW, 8, BEST)).toBe(LOADING);
});
it('has the state of missing hours, but not of places outside of every model', () => {
  const lackOver = (all: readonly Spot[], world: World) => lackOf(hoursOver(all, world).launchHours(VIEW, 7, BEST));
  const failed = (run: string) => (run === 'arome' ? blank('failed') : LOADING);
  expect(lackOver([low, fine], { answer: failed })).toEqual(blank('failed'));
  expect(lackOver([low], { answer: run => ready(() => hourOf(run), blank('failed')) })).toEqual(blank('failed'));
  const frame = (place: Standing) => (place.lat < 47 ? blank('outside') : ready({ name: 'icon-eu' }));
  expect(lackOver([low, fine], { frame })).toBeNull();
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
it('returns a list in its order, without the places that are still loading', () => {
  const page: AtPlace = ({ lat }) => (lat === high.lat ? LOADING : ready(hourOf(String(lat))));
  const { hoursAt } = hoursOver([], { page });
  expect(hoursAt([fine, high, low], 7, BEST)).toEqual(ready([hourOf('46.4'), undefined, hourOf('47.1')], LOADING));
  expect(hoursOver([], { page: () => blank('outside') }).hoursAt([low, high], 7, BEST)).toEqual(blank('outside'));
  expect(hoursOver([]).hoursAt([], 7, BEST)).toEqual(ready([]));
});

it.each([false, true])('drops withdrawn hours during rollback (replacement fails: %s)', async fails => {
  const api = new ForecastClient({ baseUrl: 'https://api.test', now: () => NOW });
  const build = (model: string, id: string, cycle = CYCLE) => buildOf({ model, id, cycle, hours: firstHours(48) });
  const old = build('gfs', 'old', CYCLE + 6 * HOUR);
  const replacement = build('gfs', 'replacement');
  const nearby = build('icon-eu', 'nearby');
  const gate = deferred<PinnedBuild>();
  const latest = vi.fn(async (model: string) => {
    if (model === 'icon-eu') return nearby;
    return api.isWithdrawn('gfs', 'old') ? gate.promise : old;
  });
  const sample = vi.fn(async (run: PinnedBuild, { frames }: { frames: readonly string[] }) => ({
    frames: frames.map(id => frameOf(id, { 'wind-gust-10m': valid(run === replacement ? 29 : 6) }))
  }));
  Object.assign(api, {
    latest,
    sample,
    profile: sample,
    catalog: async () => [
      { model: 'gfs', available: true, bounds: [-180, -90, 180, 47], nominalDxMeters: 25_000 },
      { model: 'icon-eu', available: true, bounds: [-180, 47, 180, 90], nominalDxMeters: 7000 }
    ]
  });
  const requests = new RequestCache();
  const controller = new AbortController();
  const runs = createRuns(api, requests, () => NOW, NO_STORAGE, controller.signal);
  const weeks = { day: () => LOADING, week: () => LOADING };
  const single = createPlaceHours({ api, requests, runs, weeks, clockOf: () => clockAt('Europe/Vienna', NOW) });
  const spot = field({ id: 'field', ...PLACE, lat: 46.9 });
  const other = field({ id: 'other', ...PLACE });
  const all = [spot, other];
  const places = { launches: () => ready(all), isLost: () => false } as unknown as Places;
  const files = { week: weeks.week, hoursAt: vi.fn() };
  const hours = createLaunchHours(places, { requests, single, maps: { frameAt: vi.fn(), hours: vi.fn() }, files });
  const ms = CYCLE + 12 * HOUR;
  const peek = (at: number) => known(hours.launchHours(VIEW, at, BEST, 0, true))?.get(spot.id);
  const draw = () => {
    requests.beginDraw();
    const map = known(hours.launchHours(VIEW, ms, BEST));
    const list = known(hours.hoursAt(all, ms, BEST));
    requests.endDraw();
    const verdict = (h: Hour | null | undefined) => h && say(h, { at: spot });
    return [verdict(map?.get(spot.id)), verdict(list?.[0]), map?.get(other.id)?.gust, list?.[1]?.gust];
  };
  try {
    const initial = ['ok? storm-unchecked', 'ok? storm-unchecked', 6, 6];
    await until(() => expect(draw()).toEqual(initial));
    expect(draw()).toEqual(initial);
    expect(peek(ms)?.gust).toBe(6);
    expect(peek(ms + HOUR)).toBeUndefined();
    expect(sample).toHaveBeenCalledTimes(2);
    const notify = vi.spyOn(requests, 'notify');
    api.rollbacks.observe(
      { model: 'gfs', latestBuildId: 'replacement', rolledBackFrom: ['old'], activation: [1, 2] },
      NOW
    );
    expect(notify).toHaveBeenCalledOnce();
    const renewal = runs.renew();
    await until(() => expect(latest).toHaveBeenCalledTimes(3));
    expect(peek(ms)).toBeUndefined();
    for (let i = 0; i < 3; i++) expect(draw()).toEqual([undefined, undefined, 6, 6]);
    if (fails) gate.reject(new Error('offline'));
    else gate.resolve(replacement);
    await renewal;
    const verdict = fails ? null : 'no gust-far';
    await until(() => expect(draw()).toEqual([verdict, verdict, 6, 6]));
    expect(sample).toHaveBeenCalledTimes(fails ? 2 : 3);
    expect(latest).toHaveBeenCalledTimes(3);
  } finally {
    controller.abort();
    requests.dispose();
  }
});
