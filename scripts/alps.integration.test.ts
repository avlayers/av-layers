/** The new front end's feed against the real API over the real batch's output: the same numbers as the old charts, the same on the map as in a week. */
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

/** From the Stubai valley to the Karwendel, inside the test forecast: it covers 47° to 48° north and 11° to 12° east. */
const FILES = 'http://files.test';
const ELFER = { lat: 47.0986, lon: 11.3243 };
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
/** Asks again and again, as a screen does, until the answer is there. */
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
/** Answers come in parts: hours of a week, squares of launches. */
const whole = <T>(ask: () => Reading<T>, all: (value: T) => boolean): Promise<T> =>
  vi.waitFor(
    () => {
      const value = valueOf(ask());
      if (value === null || !all(value)) throw new Error('Still in parts');
      return value;
    },
    { timeout: 20_000, interval: 40 }
  );
const weekAt = (place: LatLon): Promise<Week> =>
  whole(
    () => feed.week(place, CHOICE),
    week => [9, 13, 15].every(hour => week.at(tomorrow(hour)))
  );
/** An hour of tomorrow, well inside the forecast, epoch ms; and its noon. */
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
  it('has exactly the numbers of the old charts', async () => {
    const api = new ApiClient({ baseUrl: origin });
    const [entry] = await api.catalog();
    const build = await api.latest(entry!.model);
    const series = api.pointSeries(build, ELFER, { terrain: false, visibility: true });
    const loaded = new Map<string, PointFrame>();
    const { frames } = await series.load('forecast', AbortSignal.timeout(20_000), {});
    for (const frame of frames) loaded.set(frame.id, frame);
    const old = createPointForecast(build, ELFER, { timeZone: 'Europe/Vienna' })(
      build.manifest.frames,
      loaded
    ) as unknown as Served;
    expect(frames.length).toBeGreaterThan(60);
    old.hours.forEach((hour, i) => {
      const frame = loaded.get(build.manifest.frames[i]!.id)!;
      const before = readServedHour(hour, 12, old.semantics.capeFactor);
      const now = hourFrom({ now: frame, next: frame }, build, {
        at: Date.parse(hour.validAt),
        hour: 12,
        rough: false
      });
      /* the old charts never drew how far one can see, nor the storms around */
      expect({ ...now, sight: null, risks: null }, hour.validAt).toEqual(before);
    });
    series.dispose();
  });
  it('never calls an hour fine that the old site warns about', async () => {
    const api = new ApiClient({ baseUrl: origin });
    const [entry] = await api.catalog();
    const build = await api.latest(entry!.model);
    const greener: string[] = [];
    let warned = 0;
    for (const spot of (await launches()).slice(0, 12)) {
      const series = api.pointSeries(build, spot, { terrain: false, visibility: true });
      const { frames } = await series.load('forecast', AbortSignal.timeout(20_000), {});
      for (const frame of frames) {
        const old = assessHour(frame, build);
        const hour = hourFrom({ now: frame, next: frame }, build, {
          at: Date.parse(frame.validTime),
          hour: 12,
          rough: false
        })!;
        const { verdict } = call(facts(hour, spot), spot, PILOTS.xc);
        const danger = old.hazards.some(({ id }) => id !== 'storm-ring' && id !== 'gusts');
        const sign = danger || old.hazards.length > 0 || old.advisories.includes('unstable');
        if (sign) warned++;
        if (danger ? verdict !== 'no' : sign && verdict === 'ok')
          greener.push(`${spot.name} ${frame.validTime}: ${verdict}, ${old.hazards.map(({ id }) => id).join()}`);
      }
      series.dispose();
    }
    expect(greener).toEqual([]);
    expect(warned).toBeGreaterThan(20);
  });
  it('covers the days the run reaches, and says who made it', async () => {
    const week = await weekAt(ELFER);
    const hours = [9, 12, 15].map(hour => week.at(tomorrow(hour)));
    expect(hours.every(hour => hour && hour.levels.length > 6 && hour.temp !== null && hour.lift.climb !== null)).toBe(
      true
    );
    expect(week.run(noon())).toMatchObject({ model: 'gfs', cycle: Date.parse(data.frames[0]!.validTime) - 3_600_000 });
    expect(week.run(tomorrow(8 * 24))).toBeNull();
  });
});

it('reads a route cell by cell, with the values of a point forecast at the same place', async () => {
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
  it('stands every launch of the catalogue on its real ground', async () => {
    const list = await launches();
    const elfer = list.find(({ name }) => /elfer/i.test(name));
    expect(elfer!.alt).toBeGreaterThan(1600);
    expect(elfer!.alt).toBeLessThan(2100);
  });
  it('judges a launch as its own page does', async () => {
    const list = await launches();
    const marks = await known(() => {
      const now = feed.hoursAt(list, noon(), CHOICE);
      return now.state === 'ready' && now.value.some(hour => !hour) ? ({ state: 'loading' } as const) : now;
    });
    const apart: string[] = [];
    for (const [i, spot] of list.entries()) {
      const own = (await weekAt(spot)).at(noon())!;
      const there = marks[i]!;
      const say = (hour: Hour) => call(facts(hour, spot), spot, PILOTS.local).verdict;
      const wind = (hour: Hour) => facts(hour, spot).wind!.speed;
      expect(there.risks, spot.name).toEqual(own.risks);
      expect(Math.abs(wind(there) - wind(own)), spot.name).toBeLessThan(1.5);
      expect(Math.abs(there.gust! - own.gust!), spot.name).toBeLessThan(1.2);
      expect(Math.abs(there.lift.climb! - own.lift.climb!), spot.name).toBeLessThan(0.7);
      if (say(own) !== say(there)) apart.push(`${spot.name}: ${say(own)} and ${say(there)}`);
    }
    expect(apart.length, apart.join('; ')).toBeLessThanOrEqual(list.length / 8);
  });
  it('colours every layer from the same forecast', async () => {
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
  it('blows the same wind at every height', async () => {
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
  it('finds lift where the wind meets a slope, and never more than the slope can give', async () => {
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
  it('draws airspace with its height', async () => {
    const zones = await known(() => feed.airspace(VIEW));
    expect(zones.length).toBeGreaterThan(0);
    for (const zone of zones) {
      const [low, high] = limitsOver(zone, 0);
      expect(high, zone.name).toBeGreaterThan(low);
    }
  });
});

it('leaves a named blank where no server has an answer', async () => {
  const spot = (await launches())[0]!;
  for (const [gap, ask] of [
    ['landings', () => feed.landing(spot)],
    ['live-wind', () => feed.stations(VIEW)]
  ] as const)
    expect(await settled(ask as () => Reading<unknown>), gap).toMatchObject({ state: 'blank', gap });
});
