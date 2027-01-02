import { beforeEach, expect, it, vi } from 'vitest';
import { deferred } from '~tests/client-fetch';
import { ApiClient, type PinnedBuild, type RequestDemand } from '@av/client';
import { LAYERS, type LayerId } from '@av/contracts/layers';
import { MAX_PROFILE_LEVELS } from '@av/contracts/format';
import { maxProfileFrames } from '@av/contracts/point-products';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/air';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NOW, PLACE, valid } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import { blank, lackOf, LOADING, ready, unserved, valueOf, type Reading } from '../reading.ts';
import { createDays } from './days.ts';
import { createPlaceHours, type PlacesAt } from './placehours.ts';
import { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { runFrom, type LiveRun } from './runs/run.ts';
import { createWeeks, type Weeks } from './weeks.ts';

const VIENNA = clockAt('Europe/Vienna', NOW);
const LIFT: readonly LayerId[] = ['usable-lift-msl', 'usable-lift-agl'];
/** Cells of a quarter degree, and maps of the lift for the first three days. */
const { manifest, ...pinned } = buildOf({
  ...{ model: 'gfs', id: 'gfs', cycle: CYCLE },
  ...{ hours: firstHours(150), shown: 72 }
});
const [native] = manifest.surfaces;
const BUILD = {
  ...pinned,
  manifest: {
    ...manifest,
    surfaces: [
      { ...native, profiles: { levelCount: 3, groups: [] } },
      { ...native, kind: 'fine', layers: LIFT }
    ],
    descriptors: { ...manifest.descriptors, layers: LAYERS, maxSampleValues: 256 }
  }
} as unknown as PinnedBuild;
const RUN = runFrom(BUILD, () => NOW);
/** An hour with maps, and one after the last of them. */
const [NOON, LATER] = [CYCLE + 11 * HOUR, CYCLE + 100 * HOUR];
const EXCLUDED = { status: 'outside-domain', value: null };

/** The wind at the place itself is stronger than the one of its cell. */
const atPlace = (id: string, { lat }: LatLon) => {
  const { layers } = frameOf(id, { 'wind-10m-u': valid(lat - 50), 'usable-lift-msl': valid(2400) });
  return { id, layers: Object.fromEntries(['wind-10m-u', 'usable-lift-msl'].map(layer => [layer, layers[layer]])) };
};
type Frames = readonly string[];
type Request = { frames: Frames; priority?: RequestDemand };
let isOutside = false;
const client = new ApiClient({ baseUrl: 'https://api.test', now: () => NOW });
const profile = vi.fn(async (_: unknown, { frames }: LatLon & Request) => ({
  frames: frames.map(id => (isOutside ? { ...frameOf(id), layers: { 'sfc-temp-c': EXCLUDED } } : frameOf(id)))
}));
const samples = vi.fn(async (_: unknown, { points, frames }: Request & { points: readonly LatLon[] }) => ({
  points: points.map((place, index) => ({ index, sample: { frames: frames.map(id => atPlace(id, place)) } }))
}));
const sample = async (_: unknown, { frames, ...place }: LatLon & { frames: Frames }) => ({
  frames: frames.map(id => atPlace(id, place))
});
Object.assign(client, { profile, samples, sample });
beforeEach(() => {
  isOutside = false;
  for (const calls of [profile, samples]) calls.mockClear();
});

interface World {
  readonly run?: LiveRun;
  readonly day?: Weeks['day'];
  /** The state of the runs that follow, such as a coarser model that is still loading. */
  readonly later?: Reading<never>;
}
function start({ run = RUN, day = vi.fn(), later }: World = {}) {
  const requests = new RequestCache();
  const runs = { chain: () => ready([run], later), leaveOut: vi.fn() } as unknown as Runs;
  const { areFew, hoursAt } = createPlaceHours({ api: client, requests, runs, weeks: { day }, clockOf: () => VIENNA });
  const asked = (places: readonly LatLon[], ms: number): PlacesAt => ({
    ...{ places, ms, choice: { model: null } },
    repeat() {}
  });
  const read = (ms: number, ...places: readonly LatLon[]) => hoursAt(asked(places, ms));
  /** The hours once they have loaded. */
  const loaded = (ms: number, ...places: readonly LatLon[]): Promise<readonly Hour[]> =>
    until(() => {
      const hours = read(ms, ...places);
      expect(hours.map(hour => valueOf(hour)?.validAt)).toEqual(places.map(() => ms));
      return hours.map(hour => valueOf(hour)!);
    });
  const weeks = createWeeks({
    ...{ requests, runs, clockOf: () => VIENNA },
    dayOf: createDays(client, requests, runs.leaveOut)
  });
  return { requests, read, loaded, weeks, areFew: (places: readonly LatLon[]) => areFew(asked(places, NOON)), runs };
}
const row = (count: number) => Array.from({ length: count }, (_, i) => ({ lat: 47, lon: i / 4 }));

it('peeks across days of cold hours without fetching or losing the warm return', async () => {
  const { requests, loaded, read } = start();
  const [warm] = await loaded(NOON, PLACE);
  const peek = (ms: number) => requests.peek(() => read(ms, PLACE)[0]);
  for (let h = 1; h <= 61; h++) expect(peek(NOON + h * HOUR)).toBe(LOADING);
  expect(valueOf(peek(NOON)!)).toBe(warm);
  expect(profile).toHaveBeenCalledOnce();
  expect(samples).toHaveBeenCalledOnce();
});

it('is the hour of the page of the place, with and without a map of the lift', async () => {
  const { loaded, weeks } = start();
  for (const ms of [NOON, LATER]) {
    const page = await until(() => {
      const hour = valueOf(weeks.week(PLACE, { model: null }))?.at(ms);
      expect(hour).toBeTruthy();
      return hour;
    });
    expect((await loaded(ms, PLACE))[0]).toEqual(page);
  }
  expect(profile.mock.calls[0]![1]).not.toHaveProperty('terrain');
});
it('loads a cell of the model once for all places in it, and the values of all places in one request', async () => {
  const { loaded } = start();
  const places = [PLACE, { lat: 47.05, lon: 11.2 }, { lat: 47.3, lon: 11.3 }];
  const hours = await loaded(NOON, ...places);
  expect(hours.map(({ u }) => u)).toEqual(places.map(({ lat }) => lat - 50));
  expect(profile.mock.calls.map(([, { lat, lon, frames }]) => [lat, lon, frames])).toEqual([
    [47, 11.25, ['f11']],
    [47.25, 11.25, ['f11']]
  ]);
  for (const [, request] of profile.mock.calls) expect(request).toHaveProperty('terrain', 'model');
  /* another view needs only what is new in it */
  const beside = { lat: 47.31, lon: 11.31 };
  await loaded(NOON, places[2]!, beside);
  expect([samples.mock.calls.map(([, { points }]) => points), profile.mock.calls.length]).toEqual([
    [places, [beside]],
    2
  ]);
});
it('is missing if the values of the places cannot be loaded', async () => {
  samples.mockRejectedValueOnce(new Error('503'));
  const { read } = start();
  read(NOON, PLACE);
  await until(() => {
    expect(read(NOON, PLACE)).toEqual([blank('failed')]);
  });
});
it('leaves out the last places if they are in too many cells', async () => {
  const { read } = start();
  const states = read(LATER, ...row(210)).map(({ state }) => state);
  const count = states.indexOf('blank');
  expect(states.lastIndexOf('loading') + 1).toBe(count);
  expect(read(LATER, ...row(210)).at(-1)).toEqual(unserved('map-days'));
  await until(() => {
    expect(profile).toHaveBeenCalledTimes(count);
  });
});
it('is for few cells, however many places are in them, and not for the tiles of a saved area', () => {
  const { areFew } = start();
  const near = Array.from({ length: 200 }, (_, i) => ({ lat: 47, lon: 11 + i / 1000 }));
  expect([areFew([]), areFew(near), areFew(row(90))]).toEqual([true, true, true]);
  /* a movement of the map does not change between cells and tiles again and again */
  expect([areFew(row(101)), areFew(row(90)), areFew(row(70)), areFew(row(90))]).toEqual([false, false, true, true]);
  expect(start({ run: { ...RUN, isStored: true } }).areFew([PLACE])).toBe(false);
});
it('ignores a different model’s cell count off screen when deciding between profiles and tiles', () => {
  const { areFew, requests } = start();
  expect(areFew(row(85))).toBe(true);
  expect(requests.ahead(() => areFew(row(101)), 1)).toBe(false);
  expect(areFew(row(85))).toBe(true);
  expect(areFew(row(101))).toBe(false);
  expect(requests.peek(() => areFew(row(60)))).toBe(true);
  expect(areFew(row(85))).toBe(false);
});
it('has the forecast of a saved area without a request', () => {
  const saved = { gust: 4 } as Hour;
  const day = vi.fn(() => ready({ at: () => saved, run: () => null }));
  const { read } = start({ run: { ...RUN, isStored: true }, day });
  expect([read(LATER, PLACE), profile.mock.calls.length]).toEqual([[ready(saved)], 0]);
});
it('is blank after the end of the runs, and reports a place that the model excludes', async () => {
  const short = buildOf({ model: 'gfs', id: 'short', cycle: CYCLE, hours: [1, 2] });
  expect(start({ run: { ...RUN, build: short } }).read(LATER, PLACE)).toEqual([blank('outside')]);
  /* until a later run that may have the hour has loaded, or failed */
  for (const later of [LOADING, blank('failed')])
    expect(start({ run: { ...RUN, build: short }, later }).read(LATER, PLACE)).toEqual([later]);
  /* an hour of the finest run does not wait for them */
  const finest = start({ later: LOADING });
  await finest.loaded(NOON, PLACE);
  expect(lackOf(finest.read(NOON, PLACE)[0]!)).toBeNull();
  isOutside = true;
  const { read, runs } = start();
  expect(read(LATER, PLACE).map(lackOf)).toEqual([{ state: 'loading' }]);
  await until(() => {
    expect(runs.leaveOut).toHaveBeenCalledWith(RUN, PLACE);
  });
});

it('reads three unmetered consecutive hours of 38 launch cells with one exact profile per cell', async () => {
  const { requests, read } = start();
  const places = row(38);
  const times = [NOON - HOUR, NOON, NOON + HOUR];
  const ahead = (ms: number) => requests.ahead(() => read(ms, ...places), 1, true);
  for (const ms of times) await until(() => expect(ahead(ms).every(v => valueOf(v)?.validAt === ms)).toBe(true));
  expect(profile).toHaveBeenCalledTimes(38);
  expect(profile.mock.calls[0]![1].frames.length).toBeLessThanOrEqual(
    maxProfileFrames(MAX_PROFILE_LEVELS, Object.keys(LAYERS).length)
  );
  for (const [, request] of profile.mock.calls)
    expect(request).toMatchObject({
      frames: ['f10', 'f11', 'f12'],
      priority: { priority: 'background' },
      terrain: 'model'
    });
  expect(samples).toHaveBeenCalledTimes(12);
  for (const [, request] of samples.mock.calls) expect(request).toMatchObject({ priority: { priority: 'background' } });
  for (const ms of times.toReversed())
    expect(read(ms, ...places).map(valueOf)).toEqual(await start().loaded(ms, ...places));
});

it('promotes both pending launch requests when a pilot selects their hour', async () => {
  const { requests, read, loaded } = start();
  const gate = deferred();
  const promote = vi.fn();
  const pending = async ({ priority }: Request) => {
    priority!.promote = promote;
    await gate.promise;
    expect(priority?.priority).toBe('foreground');
  };
  const getProfile = profile.getMockImplementation()!;
  const getSamples = samples.getMockImplementation()!;
  profile.mockImplementationOnce(async (build, request) => {
    await pending(request);
    return getProfile(build, request);
  });
  samples.mockImplementationOnce(async (build, request) => {
    await pending(request);
    return getSamples(build, request);
  });
  requests.ahead(() => read(NOON, PLACE), 1, true);
  await until(() => expect([profile.mock.calls.length, samples.mock.calls.length]).toEqual([1, 1]));
  read(NOON, PLACE);
  gate.resolve();
  await loaded(NOON, PLACE);
  expect(promote).toHaveBeenCalledTimes(2);
  expect([profile.mock.calls.length, samples.mock.calls.length]).toEqual([1, 1]);
});

it('shares a selected cell with its group and projects the right frame even if the response order changes', async () => {
  const { requests, read, loaded } = start();
  const [held] = await loaded(NOON, PLACE);
  profile.mockImplementationOnce(async (_, { frames }) => ({
    frames: frames.toReversed().map(id => frameOf(id, { 'sfc-temp-c': valid(Number(id.slice(1))) }))
  }));
  await until(() => {
    const [next] = requests.ahead(() => read(NOON + HOUR, PLACE), 1, true);
    expect(valueOf(next!)?.temp).toBe(12);
  });
  expect((await loaded(NOON - HOUR, PLACE))[0]?.temp).toBe(10);
  expect((await loaded(NOON, PLACE))[0]).toBe(held);
  expect(profile.mock.calls.map(([, { frames }]) => frames)).toEqual([['f11'], ['f10', 'f12']]);
});

it('retries only the selected frame after a failed speculative group', async () => {
  const { requests, read, loaded } = start();
  profile.mockRejectedValueOnce(new Error('503'));
  await until(() => {
    expect(requests.ahead(() => read(NOON, PLACE), 1, true)).toEqual([blank('failed')]);
  });
  await loaded(NOON + HOUR, PLACE);
  expect(profile.mock.calls.map(([, { frames }]) => frames)).toEqual([['f10', 'f11', 'f12'], ['f12']]);
});

it('does not let excluded neighbours invalidate the selected cell', async () => {
  const { requests, read, loaded, runs } = start();
  profile.mockImplementationOnce(async (_, { frames }) => ({
    frames: frames.map(id => (id === 'f11' ? frameOf(id) : { ...frameOf(id), layers: { 'sfc-temp-c': EXCLUDED } }))
  }));
  await until(() => {
    expect(requests.ahead(() => read(NOON, PLACE), 1, true)).toEqual([blank('failed')]);
  });
  await loaded(NOON, PLACE);
  expect(runs.leaveOut).not.toHaveBeenCalled();
  expect(profile.mock.calls.map(([, { frames }]) => frames)).toEqual([['f10', 'f11', 'f12'], ['f11']]);
});

it('does not widen a metered read or cross a gap and honours the sample budget', async () => {
  const built = buildOf({ model: 'gfs', id: 'gfs', cycle: CYCLE, hours: [10, 11, 14, 15, 16] });
  const build = {
    ...BUILD,
    manifest: {
      ...BUILD.manifest,
      frames: built.manifest.frames,
      mapFrameCount: 5,
      descriptors: { ...BUILD.manifest.descriptors, maxSampleValues: 14 }
    }
  };
  const { requests, read } = start({ run: runFrom(build, () => NOW) });
  const places = row(5);
  for (const [ms, batch] of [
    [NOON, true],
    [NOON + 4 * HOUR, false]
  ] as const)
    await until(() => {
      const rows = requests.ahead(() => read(ms, ...places), 1, batch);
      expect(rows.every(v => valueOf(v)?.validAt === ms)).toBe(true);
    });
  expect(profile.mock.calls.map(([, { frames }]) => frames)).toEqual([
    ...places.map(() => ['f10', 'f11']),
    ...places.map(() => ['f15'])
  ]);
  expect(samples.mock.calls.map(([, { points }]) => points.length)).toEqual([2, 2, 1, 2, 2, 1]);
});
