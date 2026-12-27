import { expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild, PointFrame } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { STATUS_VALID } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import {
  ROUTE_LAYERS,
  ROUTE_NATIVE_LAYERS,
  ROUTE_PACK_SIDE,
  routePackDays,
  type RoutePack
} from '@av/contracts/route-pack';
import { latLon, xy, type LatLon, type Pos } from '@av/pilot';
import { starReasonCode } from '@av/soaring';
import { until } from '../../../test/until.ts';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NO_STORAGE, NOW } from '../../../test/served.ts';
import { clockAt } from '../../clock.ts';
import { blank, lackOf, LOADING, valueOf } from '../../reading.ts';
import { createDays } from '../days.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from '../runs/index.ts';
import { createWeeks } from '../weeks.ts';
import { createAlong } from './index.ts';
import { createPacks } from './packs.ts';

/** Cells of 0.02°, about 2 km. */
const GRID: Grid = {
  ...{ kind: 'regular-latlon', lon0: 10, lat0: 48, dx: 0.02, dy: -0.02, width: 201, height: 101 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: false }
};
const BUILD = buildOf({ model: 'icon-eu', id: 'b', cycle: CYCLE, hours: firstHours(48), grid: GRID });
/** The model of the days after that. */
const LATER = buildOf({ model: 'gfs', id: 'later', cycle: CYCLE, hours: firstHours(120), grid: GRID });
for (const { manifest } of [BUILD, LATER])
  Object.assign(manifest.descriptors.layers, { 'star-rating': { methodId: 'native-star-rating-v19' } });
const CLOCK = clockAt('Europe/Vienna', NOW);
const NOON = CLOCK.ms(13);
const BEST = { model: null };
/** About 100 km from west to east, so profiles are 11 km apart. */
const LINE: readonly Pos[] = [xy(47.2, 11), xy(47.2, 12.3)];

type Values = Readonly<Record<string, number>>;
/** Values of cells that differ from fine weather. */
type Weather = (place: LatLon, frame: string) => Values;
const reason = (factor: 'climb' | 'storm-nearby', flags = 0): number =>
  starReasonCode({ status: 'valid', stars: 3, factor, flags, checks: 0 })!;
const FINE: Values = {
  'usable-lift-msl': 2800,
  'usable-lift-agl': 1800,
  'thermal-velocity': 1.8,
  'thermal-top-msl': 2900,
  'surface-lcl-msl': 3200,
  'star-rating': 3,
  'star-rating-reason': reason('climb')
};
const isCategory = (layer: string): boolean => (ROUTE_NATIVE_LAYERS as readonly string[]).includes(layer);
const SCALES = ROUTE_LAYERS.map(layer => (isCategory(layer) ? 1 : 10));
function packOf({ manifest }: PinnedBuild, block: readonly [number, number], day: number, weather: Weather): RoutePack {
  const all = renderedFrames(manifest);
  const [first, count] = routePackDays(all, GRID)[day]!;
  const frames = all.slice(first, first + count).map(({ id }) => id);
  const side = ROUTE_PACK_SIDE;
  const values = new Int16Array(ROUTE_LAYERS.length * frames.length * side * side);
  for (const [l, layer] of ROUTE_LAYERS.entries())
    for (const [f, frame] of frames.entries())
      for (let i = 0; i < side * side; i++) {
        const column = block[0] * side + (i % side);
        const row = block[1] * side + Math.floor(i / side);
        const place = { lat: 48 - row * 0.02, lon: 10 + column * 0.02 };
        const value = weather(place, frame)[layer] ?? FINE[layer] ?? 0;
        values[(l * frames.length + f) * side * side + i] = value * SCALES[l]!;
      }
  return {
    ...{ version: 2, buildId: manifest.buildId, block, columns: side, rows: side, frames },
    ...{ layers: ROUTE_LAYERS, scales: SCALES, values },
    flags: new Uint8Array(values.length).fill(STATUS_VALID)
  };
}
interface Server {
  readonly builds?: readonly PinnedBuild[];
  readonly weather?: Weather;
  readonly frames?: (build: PinnedBuild, ids: readonly string[]) => Promise<readonly PointFrame[]>;
  readonly pack?: ApiClient['routePack'];
}
const framesOf = async (_: PinnedBuild, ids: readonly string[]): Promise<readonly PointFrame[]> =>
  ids.map(id => frameOf(id));
function serve({
  builds = [BUILD],
  weather = () => ({}),
  frames = framesOf,
  pack = async (build, block, day) => packOf(build, block, day, weather)
}: Server = {}) {
  const routePack = vi.fn(pack);
  const api = {
    catalog: async () =>
      builds.map(({ manifest: { model } }) => ({
        ...{ model, available: true, bounds: [-180, -90, 180, 90], cycle: '' },
        nominalDxMeters: model === 'gfs' ? 28_000 : 7000
      })),
    latest: async (model: string) => builds.find(({ manifest }) => manifest.model === model),
    isWithdrawn: () => false,
    profile: async (build: PinnedBuild, asked: { readonly frames: readonly string[] }) => ({
      frames: await frames(build, asked.frames)
    }),
    routePack
  } as unknown as ApiClient;
  const requests = new RequestCache();
  const runs = createRuns(api, requests, () => NOW, NO_STORAGE);
  const clockOf = () => CLOCK;
  const weeks = createWeeks({ requests, runs, dayOf: createDays(api, requests, runs.leaveOut), clockOf });
  const along = createAlong({ weeks, runs, packs: createPacks(api, requests), clockOf });
  return { along: (line = LINE, ms = NOON) => along(line, BEST, ms), routePack };
}
/** The result once everything has loaded. */
const settled = (ask: ReturnType<typeof serve>['along'], ms = NOON) =>
  until(() => {
    const answer = ask(LINE, ms);
    expect(answer.state).not.toBe('loading');
    expect(lackOf(answer)?.state).not.toBe('loading');
    return answer;
  });
const pointAt = (lon: number): Pos => xy(47.2, lon);

it('reads rain, storms, cloud and lift from the cell of every point', async () => {
  const { along } = serve({
    /* 13:00 in Vienna is eleven hours after the start of the run */
    weather: ({ lon }, frame): Values =>
      Math.abs(lon - 11.38) < 0.011 && frame === 'f11'
        ? { 'storm-level': 2, 'precip-rate': 4, 'thermal-velocity': 0 }
        : {}
  });
  const { at } = valueOf(await settled(along))!;
  expect(at(pointAt(11.38), NOON)).toMatchObject({ rain: 4, storm: 2, lift: { climb: 0 }, rough: null });
  expect(at(pointAt(11.38), NOON + HOUR)).toMatchObject({ rain: 0, storm: 0, rough: null });
  expect(at(pointAt(11.5), NOON)).toMatchObject({ rain: 0, storm: 0, risks: { storm: 0 }, rough: null });
  /* the profile is still that of the nearest stop */
  expect(at(pointAt(11.38), NOON)!.levels).toHaveLength(3);
});
it('loads the cells of the current day only and marks other days as not checked', async () => {
  const { along, routePack } = serve();
  const { at } = valueOf(await settled(along))!;
  const daysOf = () => new Set(routePack.mock.calls.map(([, , day]) => day)).size;
  expect(daysOf()).toBe(1);
  expect(at(pointAt(11.38), NOON + 24 * HOUR)!.rough).toBe('nearby');
  /* a stop has its own profile on any day */
  expect(at(LINE[0]!, NOON + 24 * HOUR)!.rough).toBeNull();
  expect(valueOf(await settled(along, NOON + 24 * HOUR))!.at(pointAt(11.38), NOON + 24 * HOUR)!.rough).toBeNull();
  expect(daysOf()).toBe(2);
});
it('reports a missing pack and keeps the profiles', async () => {
  const { along } = serve({
    pack: async () => {
      throw new Error('503');
    }
  });
  const answer = await settled(along);
  expect(lackOf(answer)).toEqual(blank('failed'));
  expect(valueOf(answer)!.at(pointAt(11.38), NOON)).toMatchObject({ rough: 'nearby', gust: 6 });
});
it('uses hazard categories of native cells only, because version 1 packs resample them', async () => {
  const surfaces = [
    { kind: 'native', grid: GRID },
    { kind: 'fine', grid: GRID }
  ];
  const fine = { ...BUILD, manifest: { ...BUILD.manifest, surfaces } } as unknown as PinnedBuild;
  const packs = createPacks(
    { routePack: async (build, block, day) => ({ ...packOf(build, block, day, () => ({})), version: 1 }) },
    new RequestCache()
  );
  const layers = await until(() => {
    const cell = packs(fine, LINE, [NOON], () => null).at(latLon(pointAt(11.38)), NOON);
    expect(cell).not.toBeNull();
    return cell!.now.layers;
  });
  expect([layers['usable-lift-msl']?.value, layers['star-rating'], layers['storm-level']]).toEqual([
    2800,
    undefined,
    undefined
  ]);
});
it('is ready with the current day, and loads the other days after that', async () => {
  let finish!: () => void;
  const later = new Promise<void>(done => {
    finish = done;
  });
  const asked: string[] = [];
  const { along } = serve({
    builds: [BUILD, LATER],
    async frames(build, ids) {
      asked.push(Number(ids[0]!.slice(1)) < 24 ? 'today' : 'other day');
      if (build === LATER) await later;
      return framesOf(build, ids);
    }
  });
  const ask = () => along(LINE, NOON);
  const answer = await until(() => {
    const found = ask();
    expect(found.state).toBe('ready');
    return found;
  });
  const inThreeDays = NOON + 72 * HOUR;
  const hourAt = (ms: number) => valueOf(ask())!.at(LINE[0]!, ms);
  expect([hourAt(NOON)?.gust, hourAt(inThreeDays), lackOf(answer)]).toEqual([6, undefined, LOADING]);
  expect(asked.lastIndexOf('today')).toBeLessThan(asked.indexOf('other day'));
  finish();
  await until(() => {
    expect(hourAt(inThreeDays)).toMatchObject({ gust: 6 });
  });
});
it('waits for complete profiles and needs two points', async () => {
  const { along } = serve({ frames: () => new Promise(() => {}) });
  along();
  await new Promise(done => {
    setTimeout(done, 50);
  });
  expect(along()).toBe(LOADING);
  expect(along(LINE.slice(0, 1))).toEqual(blank('outside'));
});
it('returns the same result until new data arrive', async () => {
  const { along } = serve();
  const answer = await settled(along);
  expect(along()).toBe(answer);
});
