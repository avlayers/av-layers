// @vitest-environment happy-dom
/** What the 3D view shows of the weather: storms and rain where the map has them, fog, and everything that the wind moves. */
import { afterEach, describe, expect, it } from 'vitest';
import { blank, ready, type Airspace, type Field, type FieldId } from '@av/feed';
import { World, type FrameContext, type Vec3 } from '@av/map/relief';
import { kmh, type Bound, type Pos } from '@av/pilot';
import { read, type Hour } from '@av/sky';
import { noon, slope } from '../../../packages/pilot/test/noon.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { airspace } from '../src/relief/objects/airspace.ts';
import { launchWind, mast } from '../src/relief/objects/mast.ts';
import { rain } from '../src/relief/objects/rain.ts';
import type { SceneObjects } from '../src/relief/objects/shared.ts';
import { streaks } from '../src/relief/objects/streaks.ts';
import { weatherFrom, type Weather } from '../src/relief/weather/index.ts';
import { showers } from '../src/relief/weather/showers.ts';
import { changed, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
await phone.walk([]);
afterEach(() => {
  connect(phone.feed);
});

const GROUND = 1000;
const elfer = slope();
const land = { at: () => GROUND };
const world = new World(elfer.at, land, land);
const isWest = ({ at }: { readonly at: Pos }): boolean => at[0] < elfer.at[0];
/** A field with a value in the west only. */
const inTheWest = (value: number): Field => ({ at: (x, y) => (isWest({ at: [x, y] }) ? value : 0) });
const NO_MAPS = { tops: null, bases: null, storms: null };
const weatherOf = (hour: Hour, maps: Partial<Parameters<typeof weatherFrom>[2]> = {}): Weather =>
  weatherFrom(world, 13, { ...NO_MAPS, hour, ...maps }, { hasLines: true, isShown: true });
/** The rain on the map; null while it is missing. */
function withRain(field: Field | null): void {
  const rainfall = field ? ready(field) : blank('failed');
  const { feed } = phone;
  connect(changed(feed, { field: (id: FieldId, ...how) => (id === 'rain' ? rainfall : feed.field(id, ...how)) }));
}

describe('thunderclouds', () => {
  const towers = ({ puffs }: Weather) => puffs.filter(({ kind }) => kind === 'tower');
  it('are where the map has storms', () => {
    const weather = weatherOf(noon({ storm: 0 }), { storms: inTheWest(3) });
    expect(towers(weather).length).toBeGreaterThan(5);
    expect(towers(weather).every(isWest)).toBe(true);
    expect(weather.bolts.length).toBeGreaterThan(0);
    expect(weather.bolts.every(isWest)).toBe(true);
  });
  it('are everywhere if there is no map and the hour has a storm', () => {
    const sides = new Set(towers(weatherOf(noon({ storm: 3 }))).map(isWest));
    expect(sides).toEqual(new Set([true, false]));
    expect(towers(weatherOf(noon()))).toEqual([]);
  });
});
describe('rain', () => {
  it('is where the map has rain, more of it if it is stronger', () => {
    const count = (rate: number): number => {
      withRain(inTheWest(rate));
      const all = showers(world, weatherOf(noon({ rain: 5 })));
      expect(all.every(isWest)).toBe(true);
      return all.length;
    };
    expect(count(4)).toBeGreaterThan(count(1) * 1.2);
    expect(count(0)).toBe(0);
  });
  it('is everywhere if the map is missing and it rains in this hour', () => {
    withRain(null);
    expect(new Set(showers(world, weatherOf(noon({ rain: 3 }))).map(isWest))).toEqual(new Set([true, false]));
    expect(showers(world, weatherOf(noon()))).toEqual([]);
  });
  it('falls from the lowest cloud', () => {
    const hour = noon({ rain: 3, wet: [[2100, 2800]], cover: { all: 1, low: 1, mid: 0, high: 0 } });
    const lowest = Math.min(...read(hour).decks.map(({ lo }) => lo));
    withRain(null);
    const tops = new Set(showers(world, weatherOf(hour)).map(({ top }) => top));
    expect([...tops]).toEqual([lowest]);
  });
});
it('has wet ground while it rains', () => {
  expect([noon({ rain: 3 }), noon()].map(hour => weatherOf(hour).conditions.isRaining)).toEqual([true, false]);
});
it('has fog as a closed layer from the ground to its top', () => {
  const hour = noon({ sight: 200 });
  const { fog } = read(hour);
  expect(fog).toBeGreaterThan(GROUND);
  expect(weatherOf(hour).conditions.deck).toEqual({ base: GROUND, top: fog, cover: 1 });
});

const context: FrameContext = {
  world,
  axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0.6, 0.8] },
  eye: [0, 2, 3],
  zoom: 1,
  isFromLaunch: false,
  dt: 0.02,
  w: 390,
  h: 500,
  toScreen: () => null,
  isHidden: () => false
};
const emptyObjects = (): SceneObjects => ({ flat: [], free: [], marks: [], moves: false });
const cornersOf = (flat: readonly number[]): readonly Vec3[] =>
  Array.from({ length: flat.length / 7 }, (_, i) => [flat[i * 7]!, flat[i * 7 + 1]!, flat[i * 7 + 2]!]);

describe('airspace', () => {
  const [x, y] = elfer.at;
  const RING: readonly Pos[] = [
    [x - 9, y - 9],
    [x + 9, y - 9],
    [x + 9, y + 9]
  ];
  const sea = (metres: number): Bound => ({ metres, overGround: false });
  const overGround = (metres: number): Bound => ({ metres, overGround: true });
  /** The corners of everything that is drawn for a zone. */
  function drawnFor(floor: Bound, ceiling: Bound): readonly Vec3[] {
    const zone: Airspace = {
      id: 'a',
      name: 'A',
      kind: 'ctl',
      cls: 'D',
      floor,
      ceiling,
      rings: [RING],
      hours: blank('outside')
    };
    connect(changed(phone.feed, { airspace: () => ready([zone]) }));
    const out = emptyObjects();
    airspace(out, context);
    return cornersOf(out.flat);
  }
  /** The lowest and the highest place, m, without the width of the lines. */
  function heightsFor(floor: Bound, ceiling: Bound): readonly number[] {
    const heights = drawnFor(floor, ceiling).map(corner => world.fromPoint(corner)[2]);
    return [Math.min(...heights), Math.max(...heights)].map(height => Math.round(height / 20) * 20);
  }
  it('has walls from its floor to its ceiling', () => {
    expect(heightsFor(sea(1500), sea(3000))).toEqual([1500, 3000]);
    expect(heightsFor(overGround(300), overGround(800))).toEqual([1300, 1800]);
    expect(heightsFor(sea(0), sea(2000))).toEqual([GROUND, 2000]);
  });
  it('is not drawn below the ground or far above the picture', () => {
    expect(drawnFor(sea(0), sea(GROUND - 100))).toEqual([]);
    expect(drawnFor(sea(5900), sea(7600))).toEqual([]);
  });
  it('has no upper edge if it continues above the picture', () => {
    expect(drawnFor(sea(1500), sea(9000)).length).toBeLessThan(drawnFor(sea(1500), sea(4500)).length);
  });
});
describe('the wind', () => {
  const [EAST, SOUTH] = [0, 2];
  const west = (own: Partial<Hour> = {}): Hour => noon({ from: 270, speed: 25, ...own });
  const north = (): Hour => noon({ from: 0, speed: 25 });
  const blows = (hour: Hour): void => connect(withHours(phone.feed, () => hour));

  it.each([
    ['west', west(), EAST],
    ['north', north(), SOUTH]
  ] as const)('from the %s points away from it at every height of the mast', (_name, hour, axis) => {
    blows(hour);
    const out = emptyObjects();
    mast(out, context, elfer, 13, weatherOf(hour));
    const winds = out.marks.filter(({ kind }) => kind === 'wind');
    expect(winds.length).toBeGreaterThan(2);
    for (const { at, tip } of winds) expect(tip![axis] - at[axis]).toBeCloseTo(1);
    const along = cornersOf(out.flat).map(corner => corner[axis] - winds[0]!.at[axis]);
    expect(Math.max(...along)).toBeGreaterThan(0.1);
    expect(Math.min(...along)).toBeGreaterThan(-0.05);
  });
  it('has its head downwind in the view from launch', () => {
    blows(west());
    const out = emptyObjects();
    launchWind(out, context, elfer, 13, 0);
    const middle = out.marks[0]!.at;
    const corners = cornersOf(out.free);
    const widest = Math.max(...corners.map(corner => Math.abs(corner[SOUTH] - middle[SOUTH])));
    const head = corners.filter(corner => Math.abs(corner[SOUTH] - middle[SOUTH]) > widest * 0.95);
    expect(head.every(corner => corner[EAST] > middle[EAST])).toBe(true);
  });
  it('is judged with its gusts in the view from launch', () => {
    const verdictFor = (gust: number) => {
      blows(noon({ speed: 10, gust: kmh(gust) }));
      const out = emptyObjects();
      launchWind(out, context, elfer, 13, 0);
      return out.marks[0]!.verdict;
    };
    expect([verdictFor(15), verdictFor(80)]).toEqual(['ok', 'no']);
  });
  it('slants the rain: it lands downwind of the cloud', () => {
    withRain(null);
    const hour = west({ rain: 4 });
    const out = emptyObjects();
    rain(out, context, weatherOf(hour));
    const corners = cornersOf(out.flat);
    const middleOf = (some: readonly Vec3[]): number => some.reduce((sum, one) => sum + one[EAST], 0) / some.length;
    const [low] = [...corners].sort((a, b) => a[1] - b[1]);
    const isLow = ([, up]: Vec3): boolean => up < low![1] + 0.2;
    expect(middleOf(corners.filter(isLow))).toBeGreaterThan(middleOf(corners.filter(one => !isLow(one))) + 0.1);
  });
  it('moves the streaks with it', () => {
    connect(changed(phone.feed, { wind: () => ready({ at: () => [6, 0] }) }));
    S.map.wind = true;
    const out = emptyObjects();
    streaks(out, context);
    /* the corners of a streak: twice its start, then its end */
    const lengths = Array.from({ length: out.flat.length / (6 * 7) }, (_, i) => {
      const [start, , end] = cornersOf(out.flat.slice(i * 6 * 7, (i + 1) * 6 * 7));
      return end![EAST] - start![EAST];
    });
    expect([out.moves, lengths.length]).toEqual([true, 260]);
    expect([Math.min(...lengths) >= 0, Math.max(...lengths) > 0.5]).toEqual([true, true]);
  });
});
