/** The feed of v2 with the real API and a build of the batch job: the same values as in the charts of v1, and the same on the map as in a week. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assessHour, type PointFrame } from '@av/client';
import { lackOf, type FieldId } from '@av/feed';
import type { LiveFeed } from '@av/feed/live';
import { call, DEFAULT_LIMITS, facts, latLon, limitsOver, xy, type Pos } from '@av/pilot';
import { climbOf, hourFrom } from '../packages/feed/src/live/air.ts';
import { madeAnew, questionsTo } from '../packages/feed/test/same.ts';
import { LOOSE, STRICT } from '../packages/pilot/test/limits.ts';
import { readServedHour, type Served } from '../packages/air/test/served.ts';
import { createPointForecast } from '../packages/windgram/src/from-av-profile.ts';
import { CHOICE, ELFER, known, openAlps, settled, VIEW, whole, type Alps } from './fixtures/alps-feed.js';

let alps: Alps;
let feed: LiveFeed;
const noon = (): number => alps.tomorrow(13);
/** The hour of a frame. */
const whenOf = (validTime: string) => ({
  at: Date.parse(validTime),
  hour: 12,
  validAt: Date.parse(validTime),
  rough: null
});
beforeAll(async () => {
  alps = await openAlps();
  feed = alps.feed;
}, 180_000);
afterAll(() => alps?.close());

describe('a week at one place', () => {
  it('has the values of the charts of v1', async () => {
    const { build } = alps;
    const frames = await alps.framesAt(ELFER);
    const loaded = new Map<string, PointFrame>(frames.map(frame => [frame.id, frame]));
    const v1 = createPointForecast(build, ELFER, { timeZone: 'Europe/Vienna' })(
      build.manifest.frames,
      loaded
    ) as unknown as Served;
    expect(frames.length).toBeGreaterThan(60);
    v1.hours.forEach((hour, i) => {
      const frame = loaded.get(build.manifest.frames[i]!.id)!;
      const before = readServedHour(hour, 12, v1.semantics.capeFactor)!;
      const now = hourFrom({ now: frame, next: frame }, build, whenOf(hour.validAt))!;
      const { status, stars } = assessHour(frame, build);
      /* the hours of v1 have no visibility, no storms nearby and no torn lift, and tell from the frame which are after the last map */
      const lift = { ...now.lift, torn: undefined };
      expect({ ...now, lift, sight: null, risks: null, rough: before.rough }, hour.validAt).toEqual({
        ...before,
        stars: status === 'hazard' ? 0 : stars
      });
    });
  });
  it('has no call in limits for an hour with a warning in v1', async () => {
    const { build } = alps;
    const missed: string[] = [];
    let warnings = 0;
    for (const spot of (await alps.launches()).slice(0, 12))
      for (const frame of await alps.framesAt(spot)) {
        const { hazards, advisories } = assessHour(frame, build);
        const hour = hourFrom({ now: frame, next: frame }, build, whenOf(frame.validTime))!;
        const { verdict } = call(facts(hour, spot), spot, LOOSE);
        const isDanger = hazards.some(({ id }) => id !== 'storm-ring');
        const isWarning = hazards.length > 0 || advisories.includes('unstable');
        if (isWarning) warnings++;
        if (isDanger ? verdict !== 'no' : isWarning && verdict === 'ok')
          missed.push(`${spot.name} ${frame.validTime}: ${verdict}, ${hazards.map(({ id }) => id).join()}`);
      }
    expect(missed).toEqual([]);
    expect(warnings).toBeGreaterThan(20);
  });
  it('has the days of the run, with its model and its start', async () => {
    const week = await alps.weekAt(ELFER);
    const hours = [9, 12, 15].map(hour => week.at(alps.tomorrow(hour)));
    expect(hours.every(hour => hour && hour.levels.length > 6 && hour.temp !== null && hour.lift.climb !== null)).toBe(
      true
    );
    expect(week.run(noon())).toMatchObject({
      model: 'gfs',
      cycle: Date.parse(alps.build.manifest.frames[0]!.validTime) - 3_600_000
    });
    expect(week.run(alps.tomorrow(8 * 24))).toBeNull();
  });
});

it('has the values of a point forecast along a route', async () => {
  const [from, to] = [xy(47.08, 11.3), xy(47.4, 11.85)];
  const on = (share: number): Pos => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share];
  const places = [0.13, 0.36, 0.62, 0.87].map(on);
  const { at } = await whole(
    () => feed.along([from, to], CHOICE, noon()),
    along => places.every(place => along.at(place, noon())?.rough === null)
  );
  for (const place of places) {
    const own = (await alps.weekAt(latLon(place))).at(noon())!;
    const cell = at(place, noon())!;
    expect(cell.risks).toEqual(own.risks);
    expect(Math.abs(cell.rain! - own.rain!)).toBeLessThan(0.3);
    expect(Math.abs(cell.lift.climb! - own.lift.climb!)).toBeLessThan(0.7);
    expect(Math.abs((cell.lift.top ?? 0) - (own.lift.top ?? 0))).toBeLessThan(400);
  }
  const last = Date.parse(alps.build.manifest.frames.at(-1)!.validTime);
  expect(at(places[0]!, last)?.rough).toBe('outlook');
});

describe('the map', () => {
  it('has the height of the terrain for every launch', async () => {
    const list = await alps.launches();
    const elfer = list.find(({ name }) => /elfer/i.test(name));
    expect(elfer!.alt).toBeGreaterThan(1600);
    expect(elfer!.alt).toBeLessThan(2100);
  });
  it.each([7, 10, 13, 16])('has the values and the calls of the launch pages at %s:00', async hour => {
    const at = alps.tomorrow(hour);
    const list = await alps.launches();
    const marks = await alps.marksOf(list, at, 'tiles');
    const different = new Set<string>();
    for (const [i, spot] of list.entries()) {
      const own = (await alps.weekAt(spot)).at(at)!;
      const mark = marks[i]!;
      const { ground, stars, risks, sight, cover, rain } = own;
      const near = (value: number | null, digits = 1): unknown =>
        value === null ? null : expect.closeTo(value, digits);
      expect(mark, spot.name).toMatchObject({
        ...{ ground: near(ground), stars, risks, sight: near(sight), rain: near(rain), gust: near(own.gust) },
        cover: { mid: near(cover.mid), low: near(cover.low, 0) },
        lift: { climb: near(own.lift.climb), clouds: own.lift.clouds }
      });
      const [here, there] = [facts(mark, spot), facts(own, spot)];
      /* the page has the wind of one column of the model, and the map interpolates between four */
      expect(Math.abs(here.wind!.speed - there.wind!.speed), spot.name).toBeLessThan(2.5);
      if (own.lift.base !== null) expect(Math.abs(mark.lift.base! - own.lift.base), spot.name).toBeLessThan(1);
      for (const limits of [STRICT, DEFAULT_LIMITS, LOOSE]) {
        const [onMap, onPage] = [call(here, spot, limits), call(there, spot, limits)];
        if (onMap.verdict !== onPage.verdict) different.add(spot.name);
        if (onPage.verdict === 'no') expect(onMap.verdict, spot.name).not.toBe('ok');
      }
    }
    expect(different.size, [...different].join()).toBeLessThanOrEqual(list.length / 8);
  });
  it('has the hours of the launch pages for a few launches, and for all of them after its last hour', async () => {
    const last = Date.parse(alps.build.manifest.frames.at(-1)!.validTime);
    expect(await settled(() => feed.field('top', last, VIEW, CHOICE, 0))).toMatchObject({ gap: 'map-days' });
    const list = await alps.launches();
    const few = await whole(
      () => feed.launchHours(VIEW, noon(), CHOICE, 0),
      all => list.every(({ id }) => all.get(id))
    );
    const later = await alps.marksOf(list, last, 'tiles');
    for (const [i, spot] of list.entries()) {
      const week = await whole(
        () => feed.week(spot, CHOICE),
        ({ at }) => !!at(last) && !!at(noon())
      );
      expect([few.get(spot.id), later[i]], spot.name).toEqual([week.at(noon()), week.at(last)]);
    }
  });
  it('has the values of the launch page in its layers', async () => {
    const spot = (await alps.launches())[0]!;
    const own = (await alps.weekAt(spot)).at(noon())!;
    const value = async (id: FieldId) => (await known(() => feed.field(id, noon(), VIEW, CHOICE, 0))).at(...spot.at);
    expect(await value('climb')).toBeCloseTo(own.lift.climb!, 0);
    expect(Math.abs((await value('gust'))! - own.gust!)).toBeLessThan(1.2);
    expect(Math.abs((await value('cover'))! - own.cover.all!)).toBeLessThan(0.2);
    expect(await value('rain')).toBeCloseTo(own.rain!, 0);
    expect(await value('top')).toBeGreaterThan(spot.alt - 600);
    for (const id of ['stars', 'cape', 'base', 'low-cloud', 'vertical'] as const)
      expect(await settled(() => feed.field(id, noon(), VIEW, CHOICE, 0)), id).toMatchObject({ state: 'ready' });
    expect(climbOf(0.4)).toBe(0);
  });
  it('has a wind at every height', async () => {
    const spot = (await alps.launches())[0]!;
    const wind = async (height: Parameters<LiveFeed['wind']>[0]) =>
      (await known(() => feed.wind(height, noon(), VIEW, CHOICE, 0))).at(...spot.at)!;
    for (const height of [
      { kind: 'surface' },
      { kind: 'sea', metres: 3000 },
      { kind: 'ground', metres: 500 }
    ] as const) {
      const [u, v] = await wind(height);
      expect(Math.hypot(u, v), height.kind).toBeLessThan(30);
    }
  });
  it('has averages that are close to the winds, for places far apart', async () => {
    for (const height of [{ kind: 'surface' }, { kind: 'sea', metres: 3000 }, { kind: 'top' }] as const) {
      const [exact, averaged] = await Promise.all(
        [0, 100_000].map(step => known(() => feed.wind(height, noon(), VIEW, CHOICE, step)))
      );
      const apart = (await alps.launches()).flatMap(({ at }) => {
        const [own, mean] = [exact!.at(...at), averaged!.at(...at)];
        return own && mean ? [Math.hypot(own[0] - mean[0], own[1] - mean[1])] : [];
      });
      expect(apart.length, height.kind).toBeGreaterThan(5);
      expect(apart.reduce((sum, one) => sum + one, 0) / apart.length, height.kind).toBeLessThan(2);
    }
  });
  it('has ridge lift at slopes, in proportion to the wind', async () => {
    const field = await known(() => feed.field('ridge', noon(), VIEW, CHOICE, 0));
    /* it uses the wind between these two heights */
    const surface = await known(() => feed.wind({ kind: 'surface' }, noon(), VIEW, CHOICE, 0));
    const above = await known(() => feed.wind({ kind: 'ground', metres: 100 }, noon(), VIEW, CHOICE, 0));
    const places = Array.from({ length: 900 }, (_, i) => [VIEW[0] + (i % 30) * 20, VIEW[1] + Math.floor(i / 30) * 20]);
    const climbs = places.map(([x, y]) => field.at(x!, y!));
    expect(climbs.filter(climb => climb !== null).length).toBeGreaterThan(500);
    expect(climbs.filter(climb => climb).length).toBeGreaterThan(20);
    places.forEach(([x, y], i) => {
      const speeds = [surface, above].map(wind => Math.hypot(...(wind.at(x!, y!) ?? [0, 0])));
      expect(climbs[i] ?? 0).toBeLessThan(Math.max(0.01, 0.85 * Math.max(...speeds)));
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

describe('the launch files', () => {
  /** The hours of a day at launches, from the files and from the pages. */
  const HOURS = [8, 10, 12, 14, 16, 18];
  const SAME = ['ground', 'u', 'v', 'gust', 'rain', 'storm', 'risks', 'stars', 'sight'] as const;
  it('have the values of the launch pages, and nearly always their calls', async () => {
    const list = await alps.launches();
    let [asked, different] = [0, 0];
    for (const spot of list) {
      const page = await alps.weekAt(spot);
      const week = await whole(
        () => feed.launchWeek(spot, list, CHOICE),
        ({ at }) => HOURS.every(hour => at(alps.tomorrow(hour)))
      );
      for (const at of HOURS.map(alps.tomorrow)) {
        const [own, there] = [week.at(at)!, page.at(at)!];
        /* the file has single precision */
        const near = (value: unknown): unknown => (typeof value === 'number' ? expect.closeTo(value, 2) : value);
        expect(own, spot.name).toMatchObject(Object.fromEntries(SAME.map(name => [name, near(there[name])])));
        expect(own.lift, spot.name).toMatchObject({ top: near(there.lift.top), climb: near(there.lift.climb) });
        const [mine, its] = [own, there].map(hour => call(facts(hour, spot), spot, DEFAULT_LIMITS));
        asked++;
        if (mine!.verdict !== its!.verdict) different++;
      }
    }
    expect(different / asked).toBeLessThan(0.1);
  });
  it('have the marks of a wide view', async () => {
    const marks = await alps.marksOf(await alps.launches(), noon(), 'files');
    /* the tiles of the map have the total cover, and the file does not. It has named launches only */
    const fromFile = marks.filter(({ cover }) => cover.all === null);
    expect(fromFile.length).toBeGreaterThan(marks.length * 0.7);
  });
});

it('has the same object as its answer until the data change', async () => {
  const spot = (await alps.launches())[0]!;
  const questions = questionsTo(feed, { place: ELFER, spot, ms: noon() });
  for (const ask of Object.values(questions)) await settled(ask);
  /* the parts that follow the first answers */
  await vi.waitFor(() => expect(lackOf(questions.hoursAt())).toBeNull(), { timeout: 20_000 });
  expect(madeAnew(questions)).toEqual([]);
}, 90_000);
it('is blank, with the name of the gap, for data that no server has', async () => {
  expect(await settled(() => feed.areas())).toMatchObject({ state: 'blank', gap: 'areas' });
});
