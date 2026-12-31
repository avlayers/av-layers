import { describe, expect, it } from 'vitest';
import type { Hour } from '@av/air';
import { blow, GROUND, inWords, noon, QUIET } from '../../test/noon.ts';
import { eastOf, GOAL, mapFrom, X } from '../../test/plain.ts';
import { ground, KREUZJOCH, sea, square, zoneOn } from '../../test/zones.ts';
import type { AirZone } from '../airspace.ts';
import type { Settled } from '../call/index.ts';
import { airOver, type AirAt } from '../facts.ts';
import { distance, latLon, type Pos } from '../geo.ts';
import { DEFAULT_LIMITS, kmh } from '../limits.ts';
import type { Relief } from '../relief.ts';
import { glideCall, zoneOnWay } from './call.ts';
import type { Glide } from './glide.ts';
import { glideTo } from './map.ts';

const FIRM: Settled = { verdict: 'ok', reason: null, soft: false };
const air = (hour: Hour): AirAt => airOver(hour, latLon(KREUZJOCH));
const CALM = noon({ speed: 0 });
const map = mapFrom(1600);
type Input = Parameters<typeof glideCall<AirZone>>[1];
/** The same air everywhere, or the air of a function of the place. */
type AirOver = AirAt | null | Input['airAt'];
interface Flying extends Partial<Input> {
  readonly over?: AirOver;
  readonly to?: Pos;
  readonly relief?: Relief;
}
/** The call for a goal 50 m above the ground, with the changes of a test. */
function callOf({ over = air(CALM), to = GOAL, relief = map.relief, ...own }: Flying = {}) {
  const line = glideTo({ ...map, relief }, to);
  const airAt = typeof over === 'function' ? over : () => over;
  return glideCall(line, { airAt, goalHeight: 50, zones: [], hasAllZones: true, start: FIRM, ...own }, DEFAULT_LIMITS);
}
const say = (flying?: Flying): string => inWords(callOf(flying));
const NEAR_GOAL = 1000;
/** Calm air on the way, and another hour within a kilometre of the goal. */
const onlyThere =
  (hour: Hour): AirOver =>
  at =>
    air(distance(at, GOAL) < NEAR_GOAL ? hour : CALM);

it('is in limits in calm air over a plain, and a no without a path', () => {
  expect(say()).toBe('ok');
  expect(say({ to: eastOf(400) })).toBe('no too-low');
  expect(callOf({ to: KREUZJOCH })).toMatchObject({ verdict: 'no', reason: 'too-low', zone: null });
});
it('is a no below the wanted height at the goal, and marginal less than 100 m over it', () => {
  const { arrivalHeight } = glideTo(map, GOAL)!;
  const over = (metres: number): string => say({ goalHeight: arrivalHeight - metres });
  expect([-1, 1, 99, 101].map(over)).toEqual(['no too-low', 'care just', 'care just', 'ok']);
});
it('is never better than the call of the start', () => {
  const from = (start: Settled): string => say({ start });
  expect(from({ verdict: 'care', reason: 'gust', soft: false })).toBe('care gust');
  expect(from({ verdict: 'unknown', reason: 'missing', soft: true })).toBe('unknown missing');
  expect(from({ verdict: 'no', reason: 'storm', soft: false })).toBe('no storm');
  expect(from({ ...FIRM, reason: 'lee-unchecked', soft: true })).toBe('ok? lee-unchecked');
});

describe('the weather', () => {
  it.each<readonly [string, Partial<Hour>]>([
    ['no storm', { storm: 3 }],
    ['no rain', { rain: 3 }],
    ['care light-rain', { rain: 0.4 }],
    ['care storm-near', { risks: { ...QUIET, storm: 1 } }],
    ['no gust-far', { gust: kmh(60) }],
    ['ok? gust-unchecked', { gust: null }],
    ['ok? storm-unchecked', { risks: null }],
    ['ok? outlook', { rough: 'outlook' }],
    ['unknown missing', { rain: null }],
    ['care sight', { sight: 3000 }],
    ['no sight', { sight: 1200 }]
  ])('at the goal counts as at the start: %s', (words, change) => {
    expect(say({ over: onlyThere({ ...CALM, ...change }) })).toBe(words);
  });
  it('counts at the time it is flown', () => {
    /* the glide takes 7 minutes */
    const rainFrom =
      (minute: number): AirOver =>
      (_at, minutes) =>
        air(minutes > minute ? noon({ speed: 0, rain: 3 }) : CALM);
    expect([6, 8].map(minute => say({ over: rainFrom(minute) }))).toEqual(['no rain', 'ok']);
    const night: AirOver = (_at, minutes) => ({ ...air(CALM), light: minutes > 6 ? 'dark' : 'day' });
    expect(say({ over: night })).toBe('no dark');
    const dusk: AirOver = (_at, minutes) => ({ ...air(CALM), light: minutes > 6 ? 'dusk' : 'day' });
    expect(say({ over: dusk })).toBe('care dusk');
  });
  it('is missing where the forecast is missing', () => {
    expect(say({ over: null })).toBe('unknown missing');
    expect(say({ over: at => (distance(at, GOAL) < NEAR_GOAL ? null : air(CALM)) })).toBe('unknown missing');
  });
  it('includes cloud on the way, and on the ground at the landing', () => {
    const cover = { all: 1, low: 1, mid: 0, high: 0 };
    expect(say({ over: air(noon({ speed: 0, wet: [[1200, 1500]], cover })) })).toBe('no in-cloud');
    /* a wing 400 m above the ground is over the fog at the landing */
    const fog = { ...CALM, ground: 600, sight: 100 };
    expect(say({ over: onlyThere(fog) })).toBe('no in-cloud');
  });
});

describe('the wind', () => {
  it('that is not known on the way makes the glide unknown', () => {
    const gap = { ...CALM, levels: CALM.levels.map(one => (one.z < 2000 ? { ...one, u: null, v: null } : one)) };
    expect(say({ over: air({ ...gap, u: null, v: null }) })).toBe('unknown missing');
    /* also if only the flight had no wind */
    const flown = { ...glideTo(map, GOAL)!, hasWind: false };
    const input = { airAt: () => air(CALM), goalHeight: 50, zones: [], hasAllZones: true, start: FIRM };
    expect(glideCall(flown, input, DEFAULT_LIMITS)).toMatchObject({ verdict: 'unknown', reason: 'missing' });
  });
  it('at the goal is compared with the limit at launch, whatever height is wanted there', () => {
    const { wind } = DEFAULT_LIMITS;
    /** This wind from the east in the lowest 100 m, and none above. */
    const windy = (speed: number): Hour => ({
      ...{ ...CALM, ...blow(90, speed * 3.6), gust: 0, ground: 600 },
      levels: [700, 900, 2100].map(z => ({ ...CALM.levels[0]!, z, ...blow(90, z === 700 ? speed * 3.6 : 0) }))
    });
    const at = (speed: number, goalHeight = 50): string => say({ goalHeight, over: onlyThere(windy(speed)) });
    expect([wind, wind + kmh(2), wind * 2].map(speed => at(speed))).toEqual(['ok', 'care wind', 'no wind-far']);
    expect(at(wind * 2, 350)).toBe('no wind-far');
    const unknown = { ...CALM, u: null, v: null, levels: CALM.levels.filter(({ z }) => z > GROUND + 200) };
    expect(callOf({ over: onlyThere(unknown) }).verdict).toBe('unknown');
  });
});

describe('the airspace', () => {
  const line = glideTo(map, GOAL)!;
  it('is met on the path at its height', () => {
    const zone = zoneOn(square(eastOf(30), 8));
    const met = (change: Partial<AirZone> = {}) => zoneOnWay(line, [{ ...zone, ...change }]);
    expect(met()).toMatchObject({ zone });
    expect(met({ floor: sea(2500) })).toBeNull();
    expect(met({ kind: 'notice' })).toBeNull();
    /* the wing passes 1,000 to 700 m above the plain at 600 m */
    expect(met({ ceiling: ground(300) })).toBeNull();
    expect(met({ ceiling: ground(1000) })).not.toBeNull();
  });
  it('is met however small it is', () => {
    const past = (east: number, aside: number) => zoneOnWay(line, [zoneOn(square([X + east, GOAL[1] + aside], 0.3))]);
    const along = Array.from({ length: 100 }, (_, i) => 5 + i / 2);
    expect(along.every(east => past(east, 0.1) !== null)).toBe(true);
    expect(along.every(east => past(east, 2) === null)).toBe(true);
  });
  it('has the place where the wing enters it, and other weather the place where it is', () => {
    const start = eastOf(0);
    const entered = callOf({ zones: [zoneOn(square(eastOf(30), 8))] }).metres!;
    expect(Math.abs(entered - distance(start, eastOf(22)))).toBeLessThan(150);
    const wet = callOf({ over: ([at]) => air(at < X + 40 ? CALM : { ...CALM, rain: 3 }) }).metres!;
    expect(wet).toBeGreaterThan(distance(start, eastOf(40)));
    expect(callOf().metres).toBeNull();
  });
  it('includes what is between the goal and the ground, whatever height is wanted there', () => {
    const under = zoneOn(square(GOAL, 1), { ceiling: ground(Math.round(line.arrivalHeight) - 100), kind: 'nogo' });
    for (const goalHeight of [50, 300])
      expect(callOf({ goalHeight, zones: [under] })).toMatchObject({ reason: 'airspace', zone: under });
  });
  it('is not named if the ground is in the way', () => {
    const wall: Relief = { at: at => (Math.abs(at - X - 30) < 3 ? 1400 : 600) };
    const closed = zoneOn(square(eastOf(15), 4), { kind: 'nogo' });
    expect(callOf({ relief: wall, zones: [closed] })).toMatchObject({ verdict: 'no', reason: 'terrain', zone: null });
  });
  it('is a no for a closed zone behind an open one, and incomplete while it is loading', () => {
    const open = zoneOn(square(eastOf(15), 4));
    const closed = zoneOn(square(eastOf(40), 4), { name: 'R', kind: 'nogo' });
    expect(callOf({ zones: [open, closed] })).toMatchObject({ verdict: 'no', zone: closed });
    expect(callOf({ zones: [open] })).toMatchObject({ verdict: 'care', reason: 'airspace', soft: false, zone: open });
    expect(say({ hasAllZones: false })).toBe('ok? air-unchecked');
  });
  describe('segment terrain range', () => {
    const rect = (x0: number, x1: number, y0: number, y1: number): readonly Pos[] => [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1]
    ];
    /** Builds a clear synthetic glide along y = 0 from `[x, ground, z]` samples. */
    function glideOf(samples: readonly (readonly [x: number, ground: number, z: number])[]): Glide {
      const steps = samples.map(([x, g, z], i) => ({
        metres: x,
        minutes: i * 0.1,
        z,
        ground: g,
        at: [x, 0] as const
      }));
      const first = steps[0]!;
      const last = steps.at(-1)!;
      return {
        ok: true,
        isFound: true,
        path: [first.at, last.at],
        steps,
        stoppedAt: null,
        arrivalHeight: last.z - last.ground,
        metres: last.metres,
        minutes: last.minutes,
        neededRatio: last.metres / (first.z - last.z),
        wingRatio: 9,
        tailwind: 0,
        hasWind: true,
        lowest: null,
        contact: null
      };
    }
    const callOn = (glide: Glide, zones: readonly AirZone[]) =>
      glideCall(
        glide,
        { airAt: () => air(CALM), goalHeight: 50, zones, hasAllZones: true, start: FIRM },
        DEFAULT_LIMITS
      );
    const shelf = zoneOn([rect(5, 10, -2, 2)], {
      name: 'Shelf',
      kind: 'nogo',
      floor: ground(250),
      ceiling: ground(301)
    });
    const cap = zoneOn([rect(5, 10, -2, 2)], {
      name: 'Cap',
      kind: 'nogo',
      floor: ground(100),
      ceiling: ground(250)
    });
    const ascending = glideOf([
      [0, 1000, 1260],
      [60, 1030, 1253],
      [120, 1030, 1246]
    ]);
    const descending = glideOf([
      [0, 1030, 1260],
      [60, 1000, 1253],
      [120, 1000, 1246]
    ]);

    it('catches an AGL floor met near the lower start of an ascending segment', () => {
      expect(callOn(ascending, [])).toMatchObject({ verdict: 'ok', reason: null, zone: null, metres: null });
      expect(zoneOnWay(ascending, [shelf])).toEqual({ zone: shelf, metres: 60 });
      expect(callOn(ascending, [shelf])).toMatchObject({
        verdict: 'no',
        reason: 'airspace',
        zone: shelf,
        metres: 60
      });
    });
    it('catches an AGL ceiling met near the higher start of a descending segment', () => {
      expect(callOn(descending, [])).toMatchObject({ verdict: 'ok', reason: null, zone: null, metres: null });
      expect(zoneOnWay(descending, [cap])).toEqual({ zone: cap, metres: 60 });
      expect(callOn(descending, [cap])).toMatchObject({
        verdict: 'no',
        reason: 'airspace',
        zone: cap,
        metres: 60
      });
    });
    it('keeps flat ground, MSL shelves, holes, notices, closed-zone precedence, and below-goal descent unchanged', () => {
      const flatHigh = glideOf([
        [0, 1030, 1260],
        [60, 1030, 1253],
        [120, 1030, 1246]
      ]);
      const flatLow = glideOf([
        [0, 1000, 1260],
        [60, 1000, 1253],
        [120, 1000, 1246]
      ]);
      expect(zoneOnWay(flatHigh, [shelf])).toBeNull();
      expect(zoneOnWay(flatLow, [shelf])).toEqual({ zone: shelf, metres: 60 });
      expect(zoneOnWay(flatLow, [cap])).toBeNull();
      expect(zoneOnWay(flatHigh, [cap])).toEqual({ zone: cap, metres: 60 });

      const mslAbove = zoneOn([rect(5, 10, -2, 2)], { kind: 'nogo', floor: sea(1280), ceiling: sea(1331) });
      const mslBelow = zoneOn([rect(5, 10, -2, 2)], { kind: 'nogo', floor: sea(1100), ceiling: sea(1250) });
      expect(zoneOnWay(ascending, [mslAbove])).toBeNull();
      expect(zoneOnWay(ascending, [mslBelow])).toBeNull();

      const withHole = zoneOn([rect(-10, 130, -20, 20), rect(-5, 125, -5, 5)], {
        kind: 'nogo',
        floor: ground(250),
        ceiling: ground(301)
      });
      expect(zoneOnWay(ascending, [withHole])).toBeNull();
      expect(zoneOnWay(ascending, [{ ...withHole, rings: [withHole.rings[0]!] }])).toMatchObject({ metres: 60 });

      expect(zoneOnWay(ascending, [{ ...shelf, kind: 'notice' }])).toBeNull();
      expect(callOn(ascending, [{ ...shelf, kind: 'notice' }])).toMatchObject({ verdict: 'ok', zone: null });

      const caution = { ...shelf, name: 'Caution', kind: 'ctl' as const };
      const laterClosed = zoneOn([rect(70, 80, -2, 2)], {
        name: 'LaterClosed',
        kind: 'nogo',
        floor: ground(200),
        ceiling: ground(301)
      });
      expect(zoneOnWay(ascending, [caution, laterClosed])).toEqual({ zone: laterClosed, metres: 120 });
      expect(callOn(ascending, [caution, laterClosed])).toMatchObject({
        verdict: 'no',
        reason: 'airspace',
        zone: laterClosed,
        metres: 120
      });
      expect(zoneOnWay(ascending, [laterClosed, shelf])).toEqual({ zone: shelf, metres: 60 });

      const belowGoal = zoneOn([rect(115, 125, -2, 2)], {
        name: 'BelowGoal',
        kind: 'nogo',
        floor: ground(0),
        ceiling: ground(100)
      });
      expect(callOn(ascending, [belowGoal])).toMatchObject({
        verdict: 'no',
        reason: 'airspace',
        zone: belowGoal,
        metres: 120
      });
    });
  });
});
