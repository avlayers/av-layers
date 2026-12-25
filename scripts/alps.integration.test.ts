/** The feed of v2 with the real API and a build of the batch job: the same values as in the charts of v1, and the same on the map as in a week. */
import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startFixtureWorker } from '~tests/scripts-wrangler.js';
import { ApiClient, assessHour, type PointFrame } from '@av/client';
import { valueOf, type FieldId, type Reading, type Week } from '@av/feed';
import { createLiveFeed, type LiveFeed } from '@av/feed/live';
import {
  call,
  facts,
  isBare,
  latLon,
  limitsOver,
  PILOTS,
  xy,
  type Box,
  type LatLon,
  type Pos,
  type Spot
} from '@av/pilot';
import type { Hour } from '@av/sky';
import { climbOf, hourFrom } from '../packages/feed/src/live/air.ts';
import { heightsOf } from '../packages/feed/src/live/ground.ts';
import { readServedHour, type Served } from '../packages/sky/test/served.ts';
import { createPointForecast } from '../packages/windgram/src/from-av-profile.ts';
import { AIRSPACE_RELEASE, landAnswer } from './fixtures/alps-land.js';
import { prepareAlpsData } from './fixtures/alps.js';

const FILES = 'http://files.test';
const ELFER = { lat: 47.0986, lon: 11.3243 };
/** From the Stubai valley to the Karwendel. The test forecast covers 47° to 48° north and 11° to 12° east. */
const middle = xy(47.25, 11.45);
const VIEW: Box = [middle[0] - 300, middle[1] - 300, middle[0] + 300, middle[1] + 300];
const CHOICE = { model: null };
let data: Awaited<ReturnType<typeof prepareAlpsData>>;
let worker: Awaited<ReturnType<typeof startFixtureWorker>>;
let origin: string;
let feed: LiveFeed;

const outside = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const address = url instanceof Request ? url.url : String(url);
  const land = landAnswer(address);
  if (land)
    return new Response(new Uint8Array(land.body), { status: land.status, headers: { 'content-type': land.type } });
  if (!address.startsWith(FILES)) return fetch(url, init);
  const file = await readFile(new URL(`../apps/preview/public${address.slice(FILES.length)}`, import.meta.url)).catch(
    () => null
  );
  return file
    ? new Response(new Uint8Array(file), { headers: { 'content-type': 'application/json' } })
    : new Response(null, { status: 404 });
};
/** Repeats a request until it has an answer, as the screen does. */
const settled = async <T>(ask: () => Reading<T>): Promise<Reading<T>> => {
  ask();
  return vi.waitFor(
    () => {
      const answer = ask();
      expect(answer.state).not.toBe('loading');
      return answer;
    },
    { timeout: 20_000, interval: 40 }
  );
};
const known = async <T>(ask: () => Reading<T>): Promise<T> => {
  const answer = await settled(ask);
  expect(answer).toMatchObject({ state: 'ready' });
  return valueOf(answer)!;
};
/** Repeats a request until the answer is complete. Hours and launches arrive in parts. */
const whole = <T>(ask: () => Reading<T>, isComplete: (value: T) => boolean): Promise<T> =>
  vi.waitFor(
    () => {
      const value = valueOf(ask());
      if (value === null || !isComplete(value)) throw new Error('The answer is not complete');
      return value;
    },
    { timeout: 20_000, interval: 40 }
  );
const weekAt = (place: LatLon): Promise<Week> =>
  whole(
    () => feed.week(place, CHOICE),
    week => [9, 13, 15].every(hour => week.at(tomorrow(hour)))
  );
/** An hour of the next day, epoch ms. */
const tomorrow = (hour: number): number => feed.clock(ELFER).ms(24 + hour);
const noon = (): number => tomorrow(13);
const launches = (): Promise<readonly Spot[]> =>
  whole(
    () => feed.launches(VIEW),
    list => list.length > 8 && !list.some(isBare)
  );

beforeAll(async () => {
  data = await prepareAlpsData();
  worker = await startFixtureWorker(data.worker, data.persistTo);
  origin = `http://${worker.address}:${worker.port}`;
  feed = createLiveFeed({
    api: origin,
    files: FILES,
    airspace: AIRSPACE_RELEASE,
    readHeights: async blob => heightsOf(PNG.sync.read(Buffer.from(await blob.arrayBuffer())).data),
    fetch: outside as typeof fetch,
    now: () => data.now
  });
  await feed.zoned;
}, 180_000);
afterAll(async () => {
  feed?.dispose();
  await worker?.stop();
  await data?.dispose();
});

describe('a week at one place', () => {
  it('has the values of the charts of v1', async () => {
    const api = new ApiClient({ baseUrl: origin });
    const [entry] = await api.catalog();
    const build = await api.latest(entry!.model);
    const series = api.pointSeries(build, ELFER, { terrain: false, visibility: true });
    const loaded = new Map<string, PointFrame>();
    const { frames } = await series.load('forecast', AbortSignal.timeout(20_000), {});
    for (const frame of frames) loaded.set(frame.id, frame);
    const v1 = createPointForecast(build, ELFER, { timeZone: 'Europe/Vienna' })(
      build.manifest.frames,
      loaded
    ) as unknown as Served;
    expect(frames.length).toBeGreaterThan(60);
    v1.hours.forEach((hour, i) => {
      const frame = loaded.get(build.manifest.frames[i]!.id)!;
      const before = readServedHour(hour, 12, v1.semantics.capeFactor);
      const now = hourFrom({ now: frame, next: frame }, build, {
        at: Date.parse(hour.validAt),
        hour: 12,
        rough: false
      });
      const { status, stars } = assessHour(frame, build);
      /* the charts of v1 have no visibility and no storms nearby */
      expect({ ...now, sight: null, risks: null }, hour.validAt).toEqual({
        ...before,
        stars: status === 'hazard' ? 0 : stars
      });
    });
    series.dispose();
  });
  it('has no call in limits for an hour with a warning in v1', async () => {
    const api = new ApiClient({ baseUrl: origin });
    const [entry] = await api.catalog();
    const build = await api.latest(entry!.model);
    const missed: string[] = [];
    let warnings = 0;
    for (const spot of (await launches()).slice(0, 12)) {
      const series = api.pointSeries(build, spot, { terrain: false, visibility: true });
      const { frames } = await series.load('forecast', AbortSignal.timeout(20_000), {});
      for (const frame of frames) {
        const { hazards, advisories } = assessHour(frame, build);
        const hour = hourFrom({ now: frame, next: frame }, build, {
          at: Date.parse(frame.validTime),
          hour: 12,
          rough: false
        })!;
        const { verdict } = call(facts(hour, spot), spot, PILOTS.xc);
        const isDanger = hazards.some(({ id }) => id !== 'storm-ring' && id !== 'gusts');
        const isWarning = hazards.length > 0 || advisories.includes('unstable');
        if (isWarning) warnings++;
        if (isDanger ? verdict !== 'no' : isWarning && verdict === 'ok')
          missed.push(`${spot.name} ${frame.validTime}: ${verdict}, ${hazards.map(({ id }) => id).join()}`);
      }
      series.dispose();
    }
    expect(missed).toEqual([]);
    expect(warnings).toBeGreaterThan(20);
  });
  it('has the days of the run, with its model and its start', async () => {
    const week = await weekAt(ELFER);
    const hours = [9, 12, 15].map(hour => week.at(tomorrow(hour)));
    expect(hours.every(hour => hour && hour.levels.length > 6 && hour.temp !== null && hour.lift.climb !== null)).toBe(
      true
    );
    expect(week.run(noon())).toMatchObject({ model: 'gfs', cycle: Date.parse(data.frames[0]!.validTime) - 3_600_000 });
    expect(week.run(tomorrow(8 * 24))).toBeNull();
  });
});

it('has the values of a point forecast along a route', async () => {
  const [from, to] = [xy(47.08, 11.3), xy(47.4, 11.85)];
  const on = (share: number): Pos => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share];
  const places = [0.13, 0.36, 0.62, 0.87].map(on);
  const { at } = await whole(
    () => feed.along([from, to], CHOICE, noon()),
    along => places.every(place => along.at(place, noon())?.rough === false)
  );
  for (const place of places) {
    const own = (await weekAt(latLon(place))).at(noon())!;
    const cell = at(place, noon())!;
    expect(cell.risks).toEqual(own.risks);
    expect(Math.abs(cell.rain! - own.rain!)).toBeLessThan(0.3);
    expect(Math.abs(cell.lift.climb! - own.lift.climb!)).toBeLessThan(0.7);
    expect(Math.abs((cell.lift.top ?? 0) - (own.lift.top ?? 0))).toBeLessThan(400);
  }
  expect(at(places[0]!, tomorrow(24 + 13))?.rough).toBe(true);
});

describe('the map', () => {
  it('has the height of the terrain for every launch', async () => {
    const list = await launches();
    const elfer = list.find(({ name }) => /elfer/i.test(name));
    expect(elfer!.alt).toBeGreaterThan(1600);
    expect(elfer!.alt).toBeLessThan(2100);
  });
  it('has the call of the launch page for nearly every launch', async () => {
    const list = await launches();
    const marks = await known(() => {
      const now = feed.hoursAt(list, noon(), CHOICE);
      return now.state === 'ready' && now.value.some(hour => !hour) ? ({ state: 'loading' } as const) : now;
    });
    const different: string[] = [];
    for (const [i, spot] of list.entries()) {
      const own = (await weekAt(spot)).at(noon())!;
      const mark = marks[i]!;
      const verdictOf = (hour: Hour) => call(facts(hour, spot), spot, PILOTS.local).verdict;
      const wind = (hour: Hour) => facts(hour, spot).wind!.speed;
      expect(mark.risks, spot.name).toEqual(own.risks);
      expect(Math.abs(wind(mark) - wind(own)), spot.name).toBeLessThan(1.5);
      expect(Math.abs(mark.gust! - own.gust!), spot.name).toBeLessThan(1.2);
      expect(Math.abs(mark.lift.climb! - own.lift.climb!), spot.name).toBeLessThan(0.7);
      const [onPage, onMap] = [verdictOf(own), verdictOf(mark)];
      if (onPage !== onMap) different.push(`${spot.name}: ${onPage} and ${onMap}`);
    }
    expect(different.length, different.join('; ')).toBeLessThanOrEqual(list.length / 8);
  });
  it('has the values of the launch page in its layers', async () => {
    const spot = (await launches())[0]!;
    const own = (await weekAt(spot)).at(noon())!;
    const value = async (id: FieldId) => (await known(() => feed.field(id, noon(), VIEW, CHOICE))).at(...spot.at);
    expect(await value('climb')).toBeCloseTo(own.lift.climb!, 0);
    expect(Math.abs((await value('gust'))! - own.gust!)).toBeLessThan(1.2);
    expect(Math.abs((await value('cover'))! - own.cover.all!)).toBeLessThan(0.2);
    expect(await value('rain')).toBeCloseTo(own.rain!, 0);
    expect(await value('top')).toBeGreaterThan(spot.alt - 600);
    for (const id of ['stars', 'cape', 'base', 'low-cloud', 'vertical'] as const)
      expect(await settled(() => feed.field(id, noon(), VIEW, CHOICE)), id).toMatchObject({ state: 'ready' });
    expect(climbOf(0.4)).toBe(0);
  });
  it('has a wind at every height', async () => {
    const spot = (await launches())[0]!;
    const wind = async (height: Parameters<LiveFeed['wind']>[0]) =>
      (await known(() => feed.wind(height, noon(), VIEW, CHOICE))).at(...spot.at)!;
    for (const height of [
      { kind: 'launch' },
      { kind: 'sea', metres: 3000 },
      { kind: 'ground', metres: 500 }
    ] as const) {
      const [u, v] = await wind(height);
      expect(Math.hypot(u, v), height.kind).toBeLessThan(30);
    }
  });
  it('has ridge lift at slopes, in proportion to the wind', async () => {
    const field = await known(() => feed.field('ridge', noon(), VIEW, CHOICE));
    const wind = await known(() => feed.wind({ kind: 'launch' }, noon(), VIEW, CHOICE));
    const places = Array.from({ length: 900 }, (_, i) => [VIEW[0] + (i % 30) * 20, VIEW[1] + Math.floor(i / 30) * 20]);
    const climbs = places.map(([x, y]) => field.at(x!, y!));
    expect(climbs.filter(climb => climb !== null).length).toBeGreaterThan(500);
    expect(climbs.filter(climb => climb).length).toBeGreaterThan(20);
    places.forEach(([x, y], i) => {
      const max = 0.85 * Math.hypot(...(wind.at(x!, y!) ?? [0, 0]));
      expect(climbs[i] ?? 0).toBeLessThan(Math.max(0.01, max));
    });
  });
  it('has airspace with its limits', async () => {
    const zones = await known(() => feed.airspace(VIEW));
    expect(zones.length).toBeGreaterThan(0);
    for (const zone of zones) {
      const [low, high] = limitsOver(zone, 0);
      expect(high, zone.name).toBeGreaterThan(low);
    }
  });
});

it('is blank, with the name of the gap, for data that no server has', async () => {
  const spot = (await launches())[0]!;
  for (const [gap, ask] of [
    ['landings', () => feed.landing(spot)],
    ['live-wind', () => feed.stations(VIEW)]
  ] as const)
    expect(await settled(ask as () => Reading<unknown>), gap).toMatchObject({ state: 'blank', gap });
});
