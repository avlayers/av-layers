// @vitest-environment happy-dom
/** What the 3D view shows of the weather and of the airspace: clouds, storms and rain where the map has them, fog, wind, zones. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blank, ready, type Airspace, type Field, type FieldId } from '@av/feed';
import { World, type FrameContext, type Vec3 } from '@av/map/relief';
import { facts, isUnder, kmh, type Bound, type Pos } from '@av/pilot';
import { read, stormCloud, type Hour } from '@av/sky';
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
const NO_LIFT: Partial<Hour> = { lift: { top: null, climb: 0, base: null, cloudTop: null, clouds: 'none' } };
const EVERYTHING = { hasLines: true, hasClouds: true, hasStorms: true };
const weatherOf = (hour: Hour | null | undefined, maps: Partial<Parameters<typeof weatherFrom>[2]> = {}): Weather =>
  weatherFrom(world, 13, { ...NO_MAPS, hour, ...maps }, EVERYTHING);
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
  });
  it('are everywhere if there is no map and the hour has a storm', () => {
    const sides = new Set(towers(weatherOf(noon({ storm: 3 }))).map(isWest));
    expect(sides).toEqual(new Set([true, false]));
    expect(towers(weatherOf(noon()))).toEqual([]);
  });
  it('start at the lowest closed layer without a cumulus', () => {
    const hour = noon({
      ...NO_LIFT,
      storm: 2,
      rain: 3,
      wet: [[2800, 6100]],
      cover: { all: 1, low: 1, mid: 1, high: 0 }
    });
    const weather = weatherOf(hour);
    const { lo } = stormCloud(read(hour));
    expect(lo).toBeCloseTo(facts(hour, elfer).air.cloudBase!, 0);
    expect(new Set(towers(weather).map(({ z }) => z))).toEqual(new Set([lo]));
    expect(weather.conditions.storm).toBe(lo);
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
  it.each([
    ['a layer', { wet: [[2100, 2800]], cover: { all: 1, low: 1, mid: 0, high: 0 } }],
    [
      'the cumulus below a higher layer',
      {
        wet: [[5900, 7000]],
        cover: { all: 0.8, low: 0.5, mid: 0.6, high: 0 },
        lift: { top: 2300, climb: 1.5, base: 2300, cloudTop: 4200, clouds: 'cumulus' }
      }
    ]
  ] as const)('falls from %s, as in the other pictures', (_name, own) => {
    const hour = noon({ rain: 3, ...own });
    withRain(null);
    const tops = new Set(showers(world, weatherOf(hour)).map(({ top }) => top));
    expect([...tops]).toEqual([read(hour).precipitation!.from]);
  });
});
it('has wet ground while it rains', () => {
  expect([noon({ rain: 3 }), noon()].map(hour => weatherOf(hour).conditions.isRaining)).toEqual([true, false]);
});
it('has fog as a closed layer from the ground to its top', () => {
  const hour = noon({ sight: 200 });
  const { fog } = read(hour);
  expect(fog).toBeGreaterThan(GROUND);
  expect(weatherOf(hour).conditions.layers).toEqual([{ base: GROUND, top: fog, cover: 1 }]);
});
describe('cloud layers', () => {
  const layersOf = (own: Parameters<typeof noon>[0]) => weatherOf(noon(own)).conditions.layers;
  const TWO = {
    wet: [
      [1850, 2150],
      [4900, 6100]
    ],
    cover: { all: 1, low: 0.9, mid: 1, high: 0 }
  } as const;
  it('are all drawn', () => {
    const { decks } = read(noon(TWO));
    expect(decks.length).toBe(2);
    expect(
      layersOf(TWO)
        .map(({ base }) => base)
        .sort((a, b) => a - b)
    ).toEqual(decks.map(({ lo }) => lo).sort((a, b) => a - b));
    expect(Math.min(...layersOf(TWO).map(({ base }) => base))).toBeCloseTo(facts(noon(TWO), elfer).air.cloudBase!, 0);
  });
  it('are drawn over fog', () => {
    const layers = layersOf({ sight: 200, wet: [[4900, 6100]], cover: { all: 1, low: 0.2, mid: 1, high: 0 } });
    expect(layers.map(({ base }) => base > 4000)).toEqual([false, true]);
    expect(layers[0]!.base).toBe(GROUND);
  });
});
describe('what the picture does not show', () => {
  const NO_CLOUD = { cover: { all: null, low: null, mid: null, high: null }, levels: [] };
  it.each([
    ['a clear sky', noon(), null],
    ['cloud without a height', noon({ cover: { all: 0.95, low: 0.95, mid: 0, high: 0 } }), 'cloud'],
    ['an hour without cloud data', noon(NO_CLOUD), 'cloud'],
    ['no forecast', null, 'forecast'],
    ['a forecast that is loading', undefined, null]
  ] as const)('is named: %s', (_name, hour, lacks) => {
    expect(weatherOf(hour).lacks).toBe(lacks);
  });
  it('makes the sky grey if cloud has no height', () => {
    const grey = weatherOf(noon({ cover: { all: 0.95, low: 0.95, mid: 0, high: 0 } })).conditions;
    expect([grey.layers, grey.overcast > 0.7]).toEqual([[], true]);
  });
});
it('has no top of the lift on the slopes where the map has no lift', () => {
  const [x, y] = elfer.at;
  const west: Field = { at: at => (at < x ? 2500 : null) };
  const { heights } = weatherOf(noon(), { tops: west }).conditions;
  expect([heights(x - 50, y)[0], heights(x + 50, y)[0]]).toEqual([2500, null]);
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
  const zoneOf = (floor: Bound, ceiling: Bound): Airspace => ({
    id: 'a',
    name: 'A',
    kind: 'ctl',
    cls: 'D',
    floor,
    ceiling,
    rings: [RING],
    hours: blank('outside')
  });
  /** The corners of everything that is drawn for a zone. */
  function drawn(zone: Airspace): readonly Vec3[] {
    connect(changed(phone.feed, { airspace: () => ready([zone]) }));
    const out = emptyObjects();
    airspace(out, context);
    return cornersOf(out.flat);
  }
  const drawnFor = (floor: Bound, ceiling: Bound): readonly Vec3[] => drawn(zoneOf(floor, ceiling));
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
  /** Whether a triangle of its floor covers a place. */
  function hasFloorOver(corners: readonly Vec3[], metres: number, [px, py]: Pos): boolean {
    const places = corners.map(corner => world.fromPoint(corner));
    return places.some((a, i) => {
      const [b, c] = [places[i + 1], places[i + 2]];
      if (i % 3 !== 0 || !b || !c || [a, b, c].some(([, , z]) => Math.abs(z - metres) > 1)) return false;
      const side = (from: Vec3, to: Vec3): number =>
        (to[0] - from[0]) * (py - from[1]) - (to[1] - from[1]) * (px - from[0]);
      const sides = [side(a, b), side(b, c), side(c, a)];
      /* not the borders, which are thin */
      return sides.reduce((sum, one) => sum + Math.abs(one)) > 5 && (Math.min(...sides) > 0 || Math.max(...sides) < 0);
    });
  }
  const square = (half: number): readonly Pos[] => [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half]
  ];
  it.each([
    ['with a hole', [square(100), square(40)]],
    [
      'in the shape of an L',
      [
        [
          [x - 100, y - 100],
          [x - 70, y - 100],
          [x - 70, y + 70],
          [x + 100, y + 70],
          [x + 100, y + 100],
          [x - 100, y + 100]
        ]
      ]
    ]
  ] as const)('has a floor below the zone and nowhere else: %s', (_name, rings) => {
    const zone = { ...zoneOf(sea(2000), sea(4000)), rings };
    const corners = drawn(zone);
    const places = Array.from({ length: 24 * 24 }, (_, i): Pos => [
      x - 104 + (i % 24) * 9 + 0.3,
      y - 104 + Math.floor(i / 24) * 9 + 0.7
    ]);
    expect(places.map(at => hasFloorOver(corners, 2000, at))).toEqual(places.map(at => isUnder(zone, at)));
  });
  it('is built once for each ground', () => {
    const heights = vi.spyOn(world, 'land');
    const zone = zoneOf(sea(1500), sea(3000));
    connect(changed(phone.feed, { airspace: () => ready([zone]) }));
    const corners = () => {
      const out = emptyObjects();
      airspace(out, context);
      return out.flat.length;
    };
    const first = corners();
    const asked = heights.mock.calls.length;
    expect([corners(), heights.mock.calls.length, asked > 0]).toEqual([first, asked, true]);
    heights.mockRestore();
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
    for (const { at, head } of winds) expect(head![axis] - at[axis]).toBeGreaterThan(0.1);
    const along = cornersOf(out.flat).map(corner => corner[axis] - winds[0]!.at[axis]);
    expect(Math.max(...along)).toBeGreaterThan(0.1);
    expect(Math.min(...along)).toBeGreaterThan(-0.05);
  });
  it('has no lift on the mast in a thunderstorm', () => {
    const kindsFor = (hour: Hour) => {
      blows(hour);
      const out = emptyObjects();
      mast(out, context, elfer, 13, weatherOf(hour));
      return new Set(out.marks.map(({ kind }) => kind));
    };
    expect(kindsFor(noon()).has('top')).toBe(true);
    expect(kindsFor(noon({ storm: 2, rain: 3 })).has('top')).toBe(false);
    expect(kindsFor(noon({ storm: 3, rain: 6, ...NO_LIFT })).has('top')).toBe(false);
  });
  it('has its head downwind in the view from launch', () => {
    blows(west());
    const out = emptyObjects();
    launchWind(out, context, elfer, 13);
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
      launchWind(out, context, elfer, 13);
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
