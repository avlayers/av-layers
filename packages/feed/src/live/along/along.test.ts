import { expect, it, vi } from 'vitest';
import { routePackReads, routePackValues, type ApiClient, type PinnedBuild, type PointFrame } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { STATUS_VALID, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import {
  ROUTE_LAYERS,
  ROUTE_NATIVE_LAYERS,
  ROUTE_PACK_SIDE,
  routePackDays,
  routePackNativeCells,
  type RoutePack
} from '@av/contracts/route-pack';
import { latLon, xy, type LatLon, type Pos } from '@av/pilot';
import { read, windAt } from '@av/air';
import { routeProfiles, pointKey } from '@av/packs/ids';
import { NoResponse } from '../network.ts';
import { starReasonCode } from '@av/soaring';
import { until } from '../../../test/until.ts';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NO_STORAGE, NOW } from '../../../test/served.ts';
import {
  COL_0_DONOR,
  COL_1439_DONOR,
  contractWrapSample,
  fineWrapPack,
  GFS_WRAP_GRID,
  MISSING_WRAP_DONOR,
  nativeWrapPack,
  wrapBuild,
  expectWrapAgreement
} from '../../../test/wrap.ts';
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
  readonly held?: ReadonlySet<string>;
  readonly weather?: Weather;
  readonly frames?: (build: PinnedBuild, ids: readonly string[]) => Promise<readonly PointFrame[]>;
  readonly pack?: ApiClient['routePack'];
}
const framesOf = async (_: PinnedBuild, ids: readonly string[]): Promise<readonly PointFrame[]> =>
  ids.map(id => frameOf(id));
function serve({
  builds = [BUILD],
  held,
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
    profile: async (build: PinnedBuild, asked: LatLon & { readonly frames: readonly string[] }) => {
      if (held && !held.has(pointKey(asked))) throw new NoResponse('Not on the phone');
      return { frames: await frames(build, asked.frames) };
    },
    routePack
  } as unknown as ApiClient;
  const requests = new RequestCache(() => !held);
  const runs = createRuns(api, requests, () => NOW, NO_STORAGE);
  const clockOf = () => CLOCK;
  const weeks = createWeeks({ requests, runs, dayOf: createDays(api, requests, runs.leaveOut), clockOf });
  const along = createAlong({
    weeks,
    runs,
    packs: createPacks(api, requests),
    clockOf,
    isOnline: () => !held || !!builds[0]?.fromDevice
  });
  return { along: (line = LINE, ms = NOON, onlyDay = false) => along(line, BEST, ms, onlyDay), routePack };
}
/** The result once everything has loaded. */
const settled = (ask: ReturnType<typeof serve>['along'], ms = NOON, line = LINE) =>
  until(() => {
    const answer = ask(line, ms);
    expect(answer.state).not.toBe('loading');
    expect(lackOf(answer)?.state).not.toBe('loading');
    return answer;
  });
const pointAt = (lon: number): Pos => xy(47.2, lon);

it.each([false, true])('reads the profiles a 100 km route holds after disconnecting (stored run %s)', async stored => {
  const held = new Set(routeProfiles(LINE.map(latLon)).map(pointKey));
  expect(held.size).toBe(12);
  expect(held.has('47.2,11.65')).toBe(true);
  const { along, routePack } = serve({ builds: [{ ...BUILD, fromDevice: stored }], held });
  const answer = await settled(along);
  expect(lackOf(answer)).toBeNull();
  expect(routePack).toHaveBeenCalledTimes(5);
  for (let i = 0; i <= 20; i++) {
    const hour = valueOf(answer)!.at(pointAt(11 + (1.3 * i) / 20), NOON)!;
    expect(hour.gust).toBe(6);
    expect(hour.levels).toHaveLength(3);
  }
});
it.each(['empty', 'legacy', 'clustered'])('retains storms without inventing winds (%s profiles)', async kind => {
  // Eleven close turns plus the goal exhaust all twelve slots before a 140 km crossing can be sampled.
  const clustered = [...Array.from({ length: 11 }, (_, i) => pointAt(10.7 + i / 500)), pointAt(12.58)];
  const line = kind === 'clustered' ? clustered : LINE;
  const { along } = serve({
    builds: [{ ...BUILD, fromDevice: true }],
    held: new Set(kind === 'empty' ? [] : line.map(at => pointKey(latLon(at)))),
    weather: ({ lon }) => ({ 'storm-level': Math.abs(lon - 11.65) < 0.02 ? 2 : 0 })
  });
  const answer = await settled(along, NOON, line);
  expect(lackOf(answer)).toEqual(kind === 'clustered' ? null : blank('offline'));
  const { at } = valueOf(answer)!;
  if (kind !== 'empty') expect(at(line[0]!, NOON)?.gust).toBe(6);
  const middle = at(pointAt(11.65), NOON, { at: () => 875 })!;
  expect(middle).toMatchObject({ storm: 2, ground: 875, levels: [], gust: null, rough: 'nearby' });
  expect(windAt(middle, 1500)).toBeNull();
  expect(at(pointAt(11.65), NOON, { at: () => null })).toBeNull();
});
it('leaves a route unavailable offline without any saved cells or profiles', async () => {
  const pack = async () => {
    throw new NoResponse('no cells');
  };
  expect(await settled(serve({ held: new Set(), pack }).along)).toEqual(blank('offline'));
});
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
it('reuses the forecast for an edited arrival after reading the other departures on the time bar', async () => {
  const { at } = valueOf(await settled(serve().along))!;
  const place = pointAt(11.38);
  const ms = CLOCK.ms(5.25);
  const first = at(place, ms)!;
  expect(first.rough).toBeNull();
  const air = read(first);
  // A long route, sampled at half-hour intervals across the day.
  for (let t = 5; t < 22; t += 0.5) for (let i = 0; i < 128; i++) at(pointAt(11 + (1.3 * i) / 128), CLOCK.ms(t + 0.25));
  const changed = at(place, ms + 1)!;
  expect(changed.at).toBe(ms + 1);
  expect(read(changed).decks).toBe(air.decks);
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
it('uses hazard categories of native cells only on a fine grid', async () => {
  const surfaces = [
    { kind: 'native', grid: GRID },
    { kind: 'fine', grid: GRID }
  ];
  const fine = { ...BUILD, manifest: { ...BUILD.manifest, surfaces } } as unknown as PinnedBuild;
  const packs = createPacks(
    { routePack: async (build, block, day) => packOf(build, block, day, () => ({})) },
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
  await until(() => expect(lackOf(along(LINE, NOON, true))).toBeNull());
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

const loadWrapRoute = async (
  build: PinnedBuild,
  route: readonly Pos[],
  check: LatLon,
  loader: ApiClient['routePack']
) => {
  const routePack = vi.fn(loader);
  const packs = createPacks({ routePack }, new RequestCache());
  const cells = await until(() => {
    const current = packs(build, route, [NOON], () => null);
    expect([current.lack, Boolean(current.at(check, NOON))]).toEqual([null, true]);
    return current;
  });
  return { cells, routePack };
};
it('selects the canonical donor on a native GFS wrap tie and matches contract and client, including missing donors', async () => {
  const build = wrapBuild('gfs-wrap-native');
  const pts = [179.874, 179.875, 179.876].map(lon => ({ lat: 10, lon }));
  const [west, tie] = pts as [LatLon, LatLon];
  for (const [label, col1439, col0, tieHazard, tieStorm, tieOd] of [
    ['opposite-valid', COL_1439_DONOR, COL_0_DONOR, 'storm', 2, true],
    ['missing-col0', COL_1439_DONOR, MISSING_WRAP_DONOR, 'hazard-data-missing', null, false],
    ['missing-col1439', MISSING_WRAP_DONOR, COL_0_DONOR, 'storm', 2, true]
  ] as const) {
    const donorFor = (col: number) => (col === 0 ? col0 : col1439);
    const packMap = new Map<string, RoutePack>();
    const { cells, routePack } = await loadWrapRoute(
      build,
      [xy(west.lat, west.lon), xy(tie.lat, tie.lon)],
      tie,
      async (b, block, day) => {
        const pack = nativeWrapPack(b, block, day, donorFor);
        packMap.set(`${block[0]},${block[1]},${day}`, pack);
        return pack;
      }
    );
    expect(routePack, label).toHaveBeenCalledTimes(2);
    const { reads } = routePackReads(
      build,
      pts.map(p => ({ ...p, frame: 'f11' }))
    );
    for (const [i, p] of pts.entries()) {
      const frame = cells.at(p, NOON)!.now;
      const client = routePackValues(build, reads[i]!, packMap)!;
      const feed = expectWrapAgreement(build, frame, client, p, donorFor);
      const wStar = contractWrapSample(build, 'thermal-velocity', p, donorFor);
      expect([feed.overdeveloped, (wStar.support & SUPPORT_OVERDEVELOPED) !== 0]).toEqual([
        client.overdeveloped,
        client.overdeveloped
      ]);
      if (p === tie) {
        expect([feed.hazard, frame.layers['storm-level']?.value ?? null, feed.overdeveloped]).toEqual([
          tieHazard,
          tieStorm,
          tieOd
        ]);
        const mean = ((col1439['thermal-velocity'] ?? 0) + (col0['thermal-velocity'] ?? 0)) / 2;
        expect(wStar.value).toBeCloseTo(mean, 6);
        expect(client.wStarMps).toBeCloseTo(mean, 6);
      }
    }
  }
});

it('selects the canonical native donor on a fine route across the wrap tie without changing continuous fine fields or fetch count', async () => {
  const fine: Grid = {
    ...{ kind: 'regular-latlon', lon0: 179.5, lat0: 10.5, dx: 0.0625, dy: -0.0625, width: 16, height: 16 },
    ...{ earthRadiusM: 6_371_229, wrapLongitude: false }
  };
  const build = wrapBuild('gfs-wrap-fine', fine);
  const pts = [179.8125, 179.875, 179.9375].map(lon => ({ lat: 10, lon }));
  const [west, tie, east] = pts as [LatLon, LatLon, LatLon];
  const nativeCells = routePackNativeCells(fine, GFS_WRAP_GRID, [0, 0]);
  const [col1439Idx, col0Idx] = [320 * GFS_WRAP_GRID.width + 1439, 320 * GFS_WRAP_GRID.width];
  expect(nativeCells).toEqual(expect.arrayContaining([col1439Idx, col0Idx]));
  for (const [label, omit, tieHazard] of [
    ['both', -1, 'storm'],
    ['missing-col0', col0Idx, 'hazard-data-missing'],
    ['missing-col1439', col1439Idx, 'storm']
  ] as const) {
    const pack = fineWrapPack(
      build,
      fine,
      nativeCells.filter(c => c !== omit)
    );
    const { cells, routePack } = await loadWrapRoute(
      build,
      [xy(west.lat, west.lon), xy(east.lat, east.lon)],
      tie,
      async () => pack
    );
    expect(routePack, label).toHaveBeenCalledTimes(1);
    const { reads, packs: keys } = routePackReads(
      build,
      pts.map(p => ({ ...p, frame: 'f11' }))
    );
    const byKey = new Map([[keys[0]!.key, pack]]);
    const donorFor = (col: number) => {
      if (320 * GFS_WRAP_GRID.width + col === omit) return MISSING_WRAP_DONOR;
      return col === 0 ? COL_0_DONOR : COL_1439_DONOR;
    };
    for (const [i, p] of pts.entries()) {
      const fineCol = 5 + i;
      const client = routePackValues(build, reads[i]!, byKey)!;
      const feed = expectWrapAgreement(build, cells.at(p, NOON)!.now, client, p, donorFor);
      expect([feed.liftMslM, client.liftMslM]).toEqual([2000 + fineCol * 100, 2000 + fineCol * 100]);
      expect(feed.wStarMps).toBeCloseTo(1 + fineCol * 0.2, 6);
      expect(client.wStarMps).toBeCloseTo(1 + fineCol * 0.2, 6);
      if (p === tie) expect(feed.hazard, label).toBe(tieHazard);
    }
  }
});
