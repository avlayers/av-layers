/** What the 3D view shows of the weather and of the airspace: where the map has them, at their height, and moved by the wind. */
import { render } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { blank, ready, unserved, type Airspace, type Field } from '@av/feed';
import { FINE, World, type FrameContext, type Vec3 } from '@av/map/relief';
import { facts, isUnder, kmh, type Bound, type Pos } from '@av/pilot';
import { read, stormCloud, type Hour } from '@av/air';
import { S } from '@av/state';
import { noon, slope } from '../../../packages/pilot/test/noon.ts';
import { createColours } from '../src/map/colours.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { areaOf } from '../src/relief/ground.ts';
import { Labels } from '../src/relief/labels/Labels.tsx';
import { landUnder } from '../src/relief/land.ts';
import { airspace } from '../src/relief/objects/airspace.ts';
import type { HeightMark } from '../src/relief/objects/index.ts';
import { launchWind, mast } from '../src/relief/objects/mast.ts';
import { rain } from '../src/relief/objects/rain.ts';
import type { SceneObjects } from '../src/relief/objects/shared.ts';
import { weatherFrom, type Weather } from '../src/relief/weather/index.ts';
import { showers } from '../src/relief/weather/showers.ts';
import { changed, feed, FROM, go, NOON, open, use, withHours } from './app.ts';
import { inkOn } from './pens.ts';

const GROUND = 1000;
const elfer = slope();
const land = { at: () => GROUND };
const world = new World(elfer.at, land, land);
const [EAST, SOUTH] = [0, 2];
const isWest = ({ at }: { readonly at: Pos }): boolean => at[0] < elfer.at[0];
/** A field with a value in the west only. */
const inTheWest = (value: number): Field => ({ at: (x, y) => (isWest({ at: [x, y] }) ? value : 0), from: FROM });
const weatherOf = (hour: Hour, storms: Field | null = null): Weather =>
  weatherFrom(
    world,
    NOON,
    { tops: null, bases: null, storms, hour },
    { hasLines: true, hasClouds: true, hasStorms: true }
  );
/** The rain on the map; null while it is missing. */
function withRain(field: Field | null): void {
  const rainfall = field ? ready(field) : blank('failed');
  use(changed({ field: (id, ...how) => (id === 'rain' ? rainfall : feed.field(id, ...how)) }));
}
/** Looks north, 100 px for each kilometre. */
const context: FrameContext = {
  world,
  axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
  eye: [0, 2, 8],
  zoom: 8,
  isFromLaunch: false,
  w: 390,
  h: 500,
  toScreen: ([x, y, z]: Vec3) => (Math.abs(x) < 2 ? [195 + x * 100, 450 - y * 100, 8 - z] : null),
  isHidden: () => false
};
function objects(draw: (out: SceneObjects) => void): SceneObjects {
  const out: SceneObjects = { flat: [], free: [], marks: [] };
  draw(out);
  return out;
}
const cornersOf = (flat: readonly number[]): readonly Vec3[] =>
  Array.from({ length: flat.length / 7 }, (_, i) => [flat[i * 7]!, flat[i * 7 + 1]!, flat[i * 7 + 2]!]);
const verticalsOf = (corners: readonly Vec3[]): readonly Vec3[] =>
  Array.from({ length: corners.length / 6 }, (_, i) => corners.slice(i * 6, i * 6 + 6))
    .filter(q => {
      const span = (k: 0 | 1 | 2) => Math.max(...q.map(p => p[k])) - Math.min(...q.map(p => p[k]));
      return span(0) < 5 && span(1) < 5 && span(2) > 500;
    })
    .map(q => q[0]!);

describe('the weather', () => {
  const towers = ({ puffs }: Weather) => puffs.filter(({ kind }) => kind === 'tower');
  it('has thunderclouds where the map has storms, or everywhere if only the hour has one', () => {
    const mapped = towers(weatherOf(noon(), inTheWest(3)));
    expect([mapped.length > 5, mapped.every(isWest)]).toEqual([true, true]);
    expect(new Set(towers(weatherOf(noon({ storm: 3 }))).map(isWest))).toEqual(new Set([true, false]));
    expect(towers(weatherOf(noon()))).toEqual([]);
  });
  it('has rain where the map has it, or everywhere if only the hour has it, from the height of the other pictures', () => {
    const hour = noon({ rain: 3, wet: [[2100, 2800]], cover: { all: 1, low: 1, mid: 0, high: 0 } });
    withRain(inTheWest(4));
    expect(showers(world, weatherOf(hour)).every(isWest)).toBe(true);
    withRain(inTheWest(0));
    expect(showers(world, weatherOf(hour))).toEqual([]);
    withRain(null);
    const all = showers(world, weatherOf(hour));
    expect(new Set(all.map(isWest))).toEqual(new Set([true, false]));
    expect(new Set(all.map(({ top }) => top))).toEqual(new Set([read(hour).precipitation!.from]));
    expect(showers(world, weatherOf(noon()))).toEqual([]);
  });
  it('has every cloud layer at the height of the check, and fog from the ground', () => {
    const hour = noon({
      wet: [
        [1850, 2150],
        [4900, 6100]
      ],
      cover: { all: 1, low: 0.9, mid: 1, high: 0 }
    });
    const bases = (of: Hour): readonly number[] =>
      weatherOf(of)
        .conditions.layers.map(({ base }) => base)
        .toSorted((a, b) => a - b);
    expect(bases(hour)).toEqual(
      read(hour)
        .decks.map(({ lo }) => lo)
        .toSorted((a, b) => a - b)
    );
    expect(bases(hour)[0]).toBeCloseTo(facts(hour, elfer).air.cloudBase!, 0);
    const foggy = noon({ sight: 200 });
    expect(weatherOf(foggy).conditions.layers).toEqual([{ base: GROUND, top: read(foggy).fog, cover: 1 }]);
    const storm = noon({ storm: 2, rain: 3, wet: [[2800, 6100]], cover: { all: 1, low: 1, mid: 1, high: 0 } });
    expect(weatherOf(storm).conditions.storm).toBe(stormCloud(read(storm)).lo);
  });
  it('names what the picture does not show', () => {
    const lacksOf = (hour: Hour | null | undefined) => weatherOf(hour as Hour).lacks;
    const cover = { all: 0.95, low: 0.95, mid: 0, high: 0 };
    expect([noon(), noon({ cover }), null, undefined].map(lacksOf)).toEqual([null, 'cloud', 'forecast', null]);
    expect(weatherOf(noon({ cover })).conditions.overcast).toBeGreaterThan(0.7);
  });
});

describe('the wind', () => {
  const blows = (hour: Hour): void => use(withHours(() => hour));
  it('points away from where it comes from at every height of the mast, and slants the rain', () => {
    for (const [from, axis] of [
      [270, EAST],
      [0, SOUTH]
    ] as const) {
      const hour = noon({ from, speed: 25 });
      blows(hour);
      const { marks } = objects(out => mast(out, context, elfer, NOON, weatherOf(hour)));
      const winds = marks.filter(({ kind }) => kind === 'wind');
      expect(winds.length).toBeGreaterThan(2);
      for (const { at, head } of winds) expect(head![axis] - at[axis]).toBeGreaterThan(0.1);
    }
    withRain(null);
    const corners = cornersOf(
      objects(out => rain(out, context, weatherOf(noon({ from: 270, speed: 25, rain: 4 })))).flat
    );
    const ground = Math.min(...corners.map(([, up]) => up)) + 0.2;
    const east = (some: readonly Vec3[]): number => some.reduce((sum, one) => sum + one[EAST], 0) / some.length;
    expect(east(corners.filter(([, up]) => up < ground))).toBeGreaterThan(
      east(corners.filter(([, up]) => up >= ground)) + 0.1
    );
  });
  it('is judged with its gusts at launch, but not above it', () => {
    const verdictsFor = (gust: number) => {
      const hour = noon({ speed: 10, gust: kmh(gust) });
      blows(hour);
      const { marks } = objects(out => mast(out, context, elfer, NOON, weatherOf(hour)));
      const [lowest, ...others] = marks.filter(({ kind }) => kind === 'wind').map(({ verdict }) => verdict);
      const [fromLaunch] = objects(out => launchWind(out, context, elfer, NOON)).marks;
      return [fromLaunch!.verdict, lowest, ...new Set(others)];
    };
    expect([verdictsFor(15), verdictsFor(80)]).toEqual([
      ['ok', 'ok', 'ok'],
      ['no', 'no', 'ok']
    ]);
  });
  it('has the lift beside it, but not in a thunderstorm', () => {
    const kindsFor = (hour: Hour): ReadonlySet<string> => {
      blows(hour);
      return new Set(objects(out => mast(out, context, elfer, NOON, weatherOf(hour))).marks.map(({ kind }) => kind));
    };
    expect([kindsFor(noon()).has('top'), kindsFor(noon({ storm: 2, rain: 3 })).has('top')]).toEqual([true, false]);
  });
  it('has the strongest of its numbers if there is not room for all, and always the top of the lift and the cloud base', async () => {
    await open();
    const page = document.createElement('div');
    const place = (z: number): Vec3 => [0, z / 1000, 0];
    const wind = (z: number, speed: number): HeightMark => ({
      ...{ kind: 'wind', at: place(z), z, speed: kmh(speed), verdict: 'ok' },
      head: [-0.6, z / 1000, 0]
    });
    const marks: readonly HeightMark[] = [
      { kind: 'top', at: place(2600), z: 2600 },
      { kind: 'base', at: place(2600), z: 2600 },
      ...[8, 34, 15, 9, 11].map((speed, i) => wind(2000 + i * 50, speed))
    ];
    const view = { kind: 'launch', spot: null, points: [], path: [], wing: null } as const;
    render(<Labels {...{ context, marks, open: view, weather: weatherOf(noon()) }} covers={[[], []]} />, page);
    const textsOf = (kind: string): readonly string[] =>
      [...page.querySelectorAll(`.relief-label[data-kind=${kind}]`)].map(({ textContent }) => textContent);
    expect([textsOf('top'), textsOf('base')]).toEqual([['2600'], ['2600']]);
    expect([textsOf('wind').includes('34'), textsOf('wind').length < 5]).toEqual([true, true]);
    render(null, page);
  });
});

describe('a zone', () => {
  const [x, y] = elfer.at;
  const square = (half: number): readonly Pos[] => [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half]
  ];
  const sea = (metres: number): Bound => ({ metres, overGround: false });
  const zoneOf = (floor: Bound, ceiling: Bound, rings: Airspace['rings'] = [square(9)]): Airspace => ({
    ...{ id: 'a', name: 'A', kind: 'ctl', cls: 'D', floor, ceiling, rings },
    hours: unserved('airspace-hours')
  });
  /** The corners of everything that is drawn for it, in world units and m. */
  function drawn(zone: Airspace, isOn = true): readonly Vec3[] {
    use(changed({ airspace: () => ready([zone]) }));
    S.map.airspace = isOn;
    return cornersOf(objects(out => airspace(out, context)).flat).map(corner => world.fromPoint(corner));
  }
  it('has walls from its floor to its ceiling, and none below the ground or far above the picture', () => {
    const heights = (floor: Bound, ceiling: Bound): readonly number[] => {
      const all = drawn(zoneOf(floor, ceiling)).map(([, , z]) => z);
      /* without the width of the lines */
      return [Math.min(...all), Math.max(...all)].map(z => Math.round(z / 50) * 50);
    };
    expect(heights(sea(1500), sea(3000))).toEqual([1500, 3000]);
    expect(heights({ metres: 300, overGround: true }, { metres: 800, overGround: true })).toEqual([1300, 1800]);
    expect(heights(sea(0), sea(2000))).toEqual([GROUND, 2000]);
    expect([drawn(zoneOf(sea(0), sea(GROUND - 100))), drawn(zoneOf(sea(5900), sea(7600)))]).toEqual([[], []]);
  });
  it('is there without the layer only for its side view', async () => {
    const zone = zoneOf(sea(1500), sea(3000));
    const isDrawn = (): boolean => drawn(zone, false).length > 0;
    await open('open:elfer');
    expect(isDrawn()).toBe(false);
    await go('zone:');
    expect(isDrawn()).toBe(true);
  });
  it('has a floor below it and nowhere else, also with a hole', () => {
    const zone = zoneOf(sea(2000), sea(4000), [square(100), square(40)]);
    const corners = drawn(zone);
    /** Whether a triangle of its floor covers a place. */
    const hasFloorOver = ([px, py]: Pos): boolean =>
      corners.some((a, i) => {
        const [b, c] = [corners[i + 1], corners[i + 2]];
        if (i % 3 !== 0 || !b || !c || [a, b, c].some(([, , z]) => Math.abs(z - 2000) > 1)) return false;
        const side = (from: Vec3, to: Vec3): number =>
          (to[0] - from[0]) * (py - from[1]) - (to[1] - from[1]) * (px - from[0]);
        const sides = [side(a, b), side(b, c), side(c, a)];
        /* not the borders, which are thin */
        return (
          sides.reduce((sum, one) => sum + Math.abs(one)) > 5 && (Math.min(...sides) > 0 || Math.max(...sides) < 0)
        );
      });
    const places = Array.from({ length: 12 * 12 }, (_, i): Pos => [
      x - 104 + (i % 12) * 18 + 0.3,
      y - 104 + Math.floor(i / 12) * 18 + 0.7
    ]);
    expect(places.map(hasFloorOver)).toEqual(places.map(at => isUnder(zone, at)));
  });
  it('clips walls whose corners lie outside the view and omits vertical edges at clip points', () => {
    const gnd: Bound = { metres: 0, overGround: true };
    const box = (x0: number, y0: number, x1: number, y1: number): Airspace['rings'] => [
      [
        [x + x0, y + y0],
        [x + x1, y + y0],
        [x + x1, y + y1],
        [x + x0, y + y1]
      ]
    ];
    const crossing = drawn(zoneOf(gnd, sea(3000), box(30, -600, 600, 600)));
    const cornerInside = drawn(zoneOf(gnd, sea(3000), box(30, -600, 600, 0)));
    expect(crossing.length).toBeGreaterThan(0);
    expect(crossing.every(([px, py]) => Math.abs(px - x) <= FINE + 2 && Math.abs(py - y) <= FINE + 2)).toBe(true);
    expect(verticalsOf(crossing)).toEqual([]);
    expect(drawn(zoneOf(gnd, sea(3000), box(400, -600, 600, 600)))).toEqual([]);
    expect(verticalsOf(cornerInside)).toHaveLength(1);
    expect(Math.hypot(verticalsOf(cornerInside)[0]![0] - (x + 30), verticalsOf(cornerInside)[0]![1] - y)).toBeLessThan(
      2
    );
    expect(verticalsOf(drawn(zoneOf(gnd, sea(3000))))).toHaveLength(4);
  });
});

it('caches more than 200 airspace zones per world without re-reading world.land on subsequent camera frames', () => {
  const [x, y] = elfer.at;
  const many: readonly Airspace[] = Array.from({ length: 300 }, (_, i) => {
    const dx = ((i % 20) - 10) * 20;
    const dy = (Math.floor(i / 20) - 7) * 20;
    const ring: readonly Pos[] = [
      [x + dx - 5, y + dy - 5],
      [x + dx + 5, y + dy - 5],
      [x + dx + 5, y + dy + 5],
      [x + dx - 5, y + dy + 5]
    ];
    return {
      id: `zone-${i}`,
      name: `Z${i}`,
      kind: 'ctl',
      cls: 'D',
      floor: { metres: 0, overGround: true },
      ceiling: { metres: 3000, overGround: false },
      rings: [ring],
      hours: unserved('airspace-hours')
    };
  });
  use(changed({ airspace: () => ready(many) }));
  S.map.airspace = true;

  const testWorld = new World(elfer.at, land, land);
  const landSpy = vi.spyOn(testWorld, 'land');
  const first = objects(out => airspace(out, { ...context, world: testWorld }));
  expect(first.flat.length).toBeGreaterThan(0);
  expect(landSpy).toHaveBeenCalled();

  /* Second camera frame on the same world (moved eye) must not query world.land for any of the 300 zones */
  landSpy.mockClear();
  const second = objects(out => airspace(out, { ...context, world: testWorld, eye: [2, 3, 7] }));
  expect(landSpy).not.toHaveBeenCalled();
  expect(second.flat.length).toBe(first.flat.length);

  /* A new world computes shapes against the new world's terrain */
  const nextWorld = new World(elfer.at, land, land);
  const nextLandSpy = vi.spyOn(nextWorld, 'land');
  objects(out => airspace(out, { ...context, world: nextWorld }));
  expect(nextLandSpy).toHaveBeenCalled();
});

describe('the ground', () => {
  it('has the colours of the layer up to the horizon', async () => {
    await open('layer:speed');
    const area = areaOf(world, 'wide');
    const [west, north, east, south] = area.box;
    const drawn = createColours()('speed', { area, needed: area.box, sampled: area.box, redraw() {} })!;
    expect([drawn.x <= west, drawn.y <= north, drawn.x + drawn.w >= east, drawn.y + drawn.h >= south]).toEqual(
      Array(4).fill(true)
    );
  });
  it('is hatched where its height is not known', async () => {
    await open();
    /* the land of the live map has no picture */
    vi.spyOn(mapStage()!, 'land', 'get').mockReturnValue(null);
    const hatches = (at: (x: number) => number | null): number => {
      const some = new World(elfer.at, { at }, { at });
      return inkOn(landUnder(some, some.box(360), 64)).filter(({ kind }) => kind === 'stroke').length;
    };
    expect([hatches(() => GROUND), hatches(at => (at < x() ? GROUND : null))]).toEqual([0, 1]);
  });
});
const x = (): number => elfer.at[0];
