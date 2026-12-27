/** What is on the map: directions, colours, signs, the order of the launches, and what it keeps in view. */
import { describe, expect, it, vi } from 'vitest';
import {
  LOADING,
  mapReading,
  ready,
  unserved,
  valueOf,
  type Airspace,
  type Feed,
  type Field,
  type FieldId
} from '@av/feed';
import { Stage, type MapDrag } from '@av/map';
import { kmh, xy, type Pos } from '@av/pilot';
import { compass, polar } from '@av/sky/math';
import { drawn, land, landNames, mapStyle } from '@av/tokens';
import { barsName } from '../src/core/bars.ts';
import { clockNow } from '../src/core/clock.ts';
import { leaveSections } from '../src/core/navigation.ts';
import { S } from '../src/core/state.ts';
import { inSight } from '../src/map/camera.ts';
import { drawnColours } from '../src/map/colours.ts';
import { windNow } from '../src/map/fields.ts';
import { launchesInView } from '../src/map/launches.ts';
import { COLOURS } from '../src/map/layers.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { drawShade } from '../src/map/shade.ts';
import { openTool } from '../src/map/tools.ts';
import { drawBarbs } from '../src/map/windmarks.ts';
import {
  changed,
  feed,
  find,
  findAll,
  FROM,
  fullFeed,
  go,
  has,
  NOON,
  open,
  pass,
  resize,
  settle,
  textOf,
  textsOf,
  use
} from './app.ts';
import { inkOn } from './pens.ts';

type Sheet = Parameters<Stage['sheet']>[0];
const inkIn = (sheet: Sheet) => inkOn(mapStage()!.sheet(sheet).canvas);
type Wind = readonly [east: number, north: number];
const inWind = (wind: Wind | null): Feed => changed({ wind: () => ready({ at: () => wind, from: FROM }) });
/** Fields with values by position. */
const withFields = (fields: Partial<Record<FieldId, Field['at']>>): Feed =>
  changed({ field: (id, ...how) => (fields[id] ? ready({ at: fields[id], from: FROM }) : feed.field(id, ...how)) });
/** Draws the map without a pane, with some of its settings changed. */
async function show(source: Feed, map: Partial<typeof S.map>): Promise<void> {
  use(source);
  await open();
  Object.assign(S.map, map);
  await settle();
}
/** A map of its own around a latitude, 200 px wide and high. */
function sheetOf(lat: number): { readonly stage: Stage; readonly c: CanvasRenderingContext2D } {
  const [x, y] = xy(lat, 11);
  const hands = { tap() {}, longPress() {}, pressMark() {}, isStill: () => true };
  const stage = new Stage({ x, y, k: 1 }, hands, () => {});
  stage.size = { w: 200, h: 200, below: 0 };
  return { stage, c: stage.sheet('lines') };
}

describe('the wind', () => {
  const MARKS = { wind: true, marks: true, flow: false, launches: false } as const;
  const WINDS: readonly Wind[] = [
    [5, 0],
    [0, 5],
    [-4, -3]
  ];
  /** The direction of the first segment of a line on the map. */
  const directionOf = ([from, to]: readonly (readonly number[])[]): number =>
    compass(to![0]! - from![0]!, from![1]! - to![1]!);
  it('has barbs with the shaft against it', async () => {
    for (const wind of WINDS) {
      await show(inWind(wind), MARKS);
      const barbs = inkIn('lines').filter(({ kind }) => kind === 'stroke');
      expect(barbs.length).toBeGreaterThan(30);
      for (const { points } of barbs) expect(directionOf(points)).toBeCloseTo(polar(...wind).from, 4);
    }
  });
  it('moves its lines with it', async () => {
    for (const wind of WINDS) {
      await show(inWind(wind), { ...MARKS, marks: false, flow: true });
      const { points } = inkIn('flow').find(({ kind }) => kind === 'stroke')!;
      expect(directionOf(points)).toBeCloseTo((polar(...wind).from + 180) % 360, 4);
    }
  });
  it('keeps its lines for a moment while another hour loads', async () => {
    const wind = inWind([5, 0]);
    const noonOnly = changed({
      wind: (height, ms, ...how) => (ms === clockNow().ms(NOON) ? wind.wind(height, ms, ...how) : LOADING)
    });
    await show(noonOnly, { ...MARKS, marks: false, flow: true });
    const cleared = vi.spyOn(mapStage()!, 'clear');
    const isCleared = (): boolean => cleared.mock.calls.some(([sheet]) => sheet === 'flow');
    S.t = NOON + 1;
    await settle();
    expect(isCleared()).toBe(false);
    await pass(400);
    expect(isCleared()).toBe(true);
    cleared.mockRestore();
  });
  it('has its feathers on the other side south of the equator', async () => {
    await show(inWind([0, -5]), MARKS);
    const feathers = (lat: number): number => {
      const { stage, c } = sheetOf(lat);
      drawBarbs(stage, 'lines', mapStyle.light);
      const { points } = inkOn(c.canvas).find(({ kind }) => kind === 'stroke')!;
      return Math.sign(points.at(-1)![0] - points[0]![0]);
    };
    expect([feathers(47), feathers(-37)]).toEqual([1, -1]);
  });
  it('between two hours is that of the nearest hour if the other one is not known', async () => {
    await open();
    use(changed({ wind: (_, ms) => ready({ at: () => (ms === clockNow().ms(14) ? null : [4, 0]), from: FROM }) }));
    const at = (t: number) => {
      S.t = t;
      return windNow()!(S.map.x, S.map.y);
    };
    expect([13.4, 13.6, 14.4, 14.6].map(at)).toEqual([[4, 0], null, null, [4, 0]]);
  });
});

describe('the weather signs', () => {
  it('are a cloud for a storm, a darker one for a severe storm, and only a bolt for dry lightning', async () => {
    const { cloud, severe, bolt, dryBolt } = drawn.storm;
    const signsAt = async (level: number): Promise<readonly boolean[]> => {
      await show(withFields({ storm: () => level, rain: () => 3 }), { rain: true, launches: false });
      const fills = new Set(inkIn('lines').flatMap(({ kind, color }) => (kind === 'fill' ? [color] : [])));
      return [cloud, severe, bolt, dryBolt].map(color => fills.has(color));
    };
    expect(await signsAt(0)).toEqual([false, false, false, false]);
    expect(await signsAt(1)).toEqual([false, false, false, true]);
    expect(await signsAt(2)).toEqual([true, false, true, false]);
    expect(await signsAt(3)).toEqual([false, true, true, false]);
  });
  it('show every storm that is as wide as the step that the feed gets', async () => {
    let step = 0;
    const read: Feed['field'] = (...how) => {
      step = how[4];
      return feed.field(...how);
    };
    await show(changed({ field: read }), { rain: true });
    expect([step * S.map.k > 8, step * S.map.k < 17]).toEqual([true, true]);
    const { x: cx, y: cy, k } = S.map;
    for (let n = 0; n < 8; n++) {
      /* one cell somewhere in the middle of the map, severe in its centre */
      const [x, y] = [cx + ((n * 37) % 90) / k, cy - ((n * 53) % 150) / k];
      const isThere = (at: number, up: number): boolean => at >= x && at < x + step && up >= y && up < y + step;
      await show(withFields({ storm: (at, up) => (isThere(at, up) ? 2 : 0), rain: () => 0 }), { k, rain: true });
      const bolts = inkIn('lines').filter(({ kind, color }) => kind === 'fill' && color === drawn.storm.bolt);
      expect(bolts, `cell ${n}`).toHaveLength(1);
    }
  });
});

describe('the colours', () => {
  it('are those of the current hour, and between two hours a mix', async () => {
    await show(feed, { layer: 'climb' });
    expect(drawnColours()!.key).toContain(`|${NOON}|`);
    S.t = NOON + 0.5;
    await settle();
    expect(drawnColours()!.key).toMatch(new RegExp(`\\|${NOON}\\|.*,0\\.5,`));
  });
  it('of another hour stay only for a moment while an hour loads, and those of another day do not', async () => {
    const onlyNoon = changed({
      field: (id, ms, ...how) => (ms === clockNow().ms(NOON) ? feed.field(id, ms, ...how) : LOADING)
    });
    await show(onlyNoon, { layer: 'climb' });
    const isDrawnAt = async (t: number): Promise<boolean> => {
      S.t = t;
      await settle();
      return drawnColours() !== null;
    };
    expect(await isDrawnAt(NOON + 1)).toBe(true);
    await pass(400);
    expect(drawnColours()).toBeNull();
    expect([await isDrawnAt(NOON), await isDrawnAt(NOON + 24)]).toEqual([true, false]);
  });
  it('are over land in one colour, so they are those of the legend', async () => {
    await open();
    const look = vi.spyOn(mapStage()!.land!, 'look');
    const colours = (): number => new Set(look.mock.lastCall![0].heights.map(([, color]) => color)).size;
    for (const theme of landNames.filter(name => !land[name].photo)) {
      await go(`theme:${theme}`, 'layer:climb');
      expect(colours(), theme).toBe(1);
      await go('layer:call');
      expect(colours(), theme).toBeGreaterThan(1);
    }
    look.mockRestore();
  });
  it('have a legend for every layer', async () => {
    await open();
    for (const id of COLOURS) {
      S.map.layer = id;
      await settle();
      expect(textOf('.key b'), id).toMatch(/[a-z]/);
    }
  });
  it('are hatched where the layer or the rain has no value, but not where there is no lift', async () => {
    const isHatched = async (
      map: Partial<typeof S.map>,
      fields: Parameters<typeof withFields>[0]
    ): Promise<boolean> => {
      await show(withFields(fields), map);
      return inkIn('lines').some(({ color }) => color === drawn.noData.color);
    };
    const west = (x: number): number | undefined => (x > S.map.x ? undefined : 3);
    expect(await isHatched({ layer: 'gust' }, { gust: () => 3 })).toBe(false);
    expect(await isHatched({ layer: 'gust' }, { gust: west })).toBe(true);
    expect(await isHatched({ layer: 'top' }, { top: () => null })).toBe(false);
    expect(await isHatched({ rain: false }, { rain: west })).toBe(false);
    expect(await isHatched({ rain: true }, { rain: west })).toBe(true);
  });
  it('are hatched where the wind is below the ground, which is not calm', async () => {
    const isHatched = async (wind: Wind | null): Promise<boolean> => {
      await show(inWind(wind), { layer: 'speed' });
      return inkIn('lines').some(({ color }) => color === drawn.noData.color);
    };
    expect([await isHatched([0, 0]), await isHatched(null)]).toEqual([false, true]);
  });
  it('have tags at the highest and lowest values', async () => {
    await open();
    const { x } = S.map;
    await show(withFields({ top: at => 2000 + (at - x) }), { layer: 'top', peaks: true, launches: false });
    const placesOf = (color: string): readonly number[] =>
      inkIn('top').flatMap(ink => (ink.color === color ? ink.points.map(([px]) => px) : []));
    const { high, low } = drawn.peak;
    expect(Math.min(...placesOf(high))).toBeGreaterThan(Math.max(...placesOf(low)));
  });
  it('of the wind have its speed at the selected altitude, also at the launches and in the picker', async () => {
    const strongAloft: Feed['wind'] = height =>
      ready({ at: () => [kmh('metres' in height && height.metres === 3000 ? 60 : 10), 0], from: FROM });
    const speeds = (): ReadonlySet<string> => new Set(textsOf('.mark-pin[data-form=value] b'));
    await show(changed({ wind: strongAloft }), { layer: 'speed', height: { kind: 'sea', metres: 3000 } });
    expect(speeds()).toEqual(new Set(['60']));
    await go('layers');
    expect(textOf('[data-act="layer:speed"] .thumb-value')).toBe('60');
    /* at the surface every launch has its own wind */
    await show(changed({ wind: strongAloft }), { layer: 'speed', height: { kind: 'surface' } });
    expect(speeds().size).toBeGreaterThan(1);
  });
});

it('draws low airspace stronger than high airspace, in colours for the ground below it', async () => {
  const [zone] = valueOf(feed.airspace([0, 0, 1e6, 1e6]))!;
  const zoneFrom = (kind: Airspace['kind'], metres: number): Airspace => ({
    ...zone!,
    kind,
    floor: { ...zone!.floor, metres }
  });
  await show(changed({ airspace: () => ready([zoneFrom('ctl', 0), zoneFrom('nogo', 3000)]) }), { airspace: true });
  const area = (kind: 'ctl' | 'nogo', look: 'light' | 'dark' = 'light') =>
    inkIn('lines').find(ink => ink.kind === 'fill' && ink.color === mapStyle[look].airspace[kind].color)?.opacity;
  expect([area('ctl'), area('nogo')]).toEqual([drawn.zone.low.fill, drawn.zone.high.fill]);
  S.theme = 'sat';
  await settle();
  expect([area('ctl', 'light'), area('ctl', 'dark')]).toEqual([undefined, drawn.zone.low.fill]);
  /* a coloured layer covers the dark land */
  S.map.layer = 'climb';
  await settle();
  expect([area('ctl', 'light'), area('ctl', 'dark')]).toEqual([drawn.zone.low.fill, undefined]);
});
it('is shaded without a signal, except for the saved areas that reach the hour', async () => {
  await open();
  const { stage, c } = sheetOf(47);
  const at = vi.spyOn(stage, 'at');
  const drawImage = vi.fn();
  Object.assign(c, { drawImage });
  const areas = valueOf(fullFeed.areas())!;
  const area = { ...areas.list[0]!, share: 1, made: clockNow().ms(0), days: 2 };
  /** Whether it is shaded, and whether an area is cut out of the shade. */
  const shadeAt = (online: boolean, t: number): readonly boolean[] => {
    use(changed({ online, areas: () => ready({ ...areas, list: [area] }) }));
    S.t = t;
    for (const mock of [at, drawImage]) mock.mockClear();
    drawShade(stage, mapStyle.light);
    return [drawImage.mock.calls.length > 0, at.mock.calls.length > 0];
  };
  expect([shadeAt(true, NOON), shadeAt(false, NOON), shadeAt(false, 4 * 24 + NOON)]).toEqual([
    [false, false],
    [true, true],
    [true, false]
  ]);
});

describe('the launches', () => {
  const names = (): readonly string[] => launchesInView().map(({ spot }) => spot.id);
  it('are in the order: open, saved, then the best day', async () => {
    await open();
    await go(`open:${names()[1]}`);
    const [opened, best, , , fifth] = names();
    S.saved = [launchesInView()[4]!.spot];
    await settle();
    expect(names().slice(0, 3)).toEqual([opened, fifth, best]);
    /* also if the feed does not have the open launch any more */
    use(changed({ launches: view => mapReading(feed.launches(view), list => list.filter(({ id }) => id !== opened)) }));
    await settle();
    expect(names()[0]).toBe(opened);
  });
  it('without an hour are points, except those with a forecast that is loaded for another part of the screen', async () => {
    await open();
    S.map.k = 0.5;
    use(changed({ launchHours: () => unserved('map-days') }));
    await settle();
    const known = (): readonly string[] =>
      launchesInView().flatMap(({ spot, assessment }) => (assessment.facts ? [spot.id] : []));
    /* the time bar has the hours of the launch in the middle */
    expect(known()).toEqual(['seegrube']);
    expect(findAll('.mark-pin[data-form=point]').length).toBeGreaterThan(5);
    await go('open:elfer');
    expect(known()).toEqual(['elfer', 'seegrube']);
  });
});

it('marks the launch whose hours the time bar has, while none is open', async () => {
  const marked = (): readonly (string | null)[] => findAll('.mark-pin[data-bars]').map(({ dataset }) => dataset['id']!);
  await open();
  expect(marked()).toEqual([launchesInView().find(({ spot }) => spot.name === barsName('main'))!.spot.id]);
  await go('open:elfer');
  expect(marked()).toEqual([]);
});
describe('the view', () => {
  const view = (): readonly number[] => [S.map.x, S.map.y, S.map.k];
  it('shows the range of a glide once the terrain has loaded, unless the pilot has moved the map', async () => {
    const isMoved = async (move: () => void): Promise<boolean> => {
      await open('open:elfer');
      use(changed({ relief: () => LOADING }));
      await go('glide');
      move();
      const before = view();
      use(feed);
      await settle();
      return view().join() !== before.join();
    };
    expect(await isMoved(() => {})).toBe(true);
    const drag = (): void => {
      S.map.x += 20;
      leaveSections();
    };
    expect(await isMoved(drag)).toBe(false);
  });
  it('keeps the open launch free when its pane grows and when the phone is turned', async () => {
    await open('open:elfer');
    const { at } = S.site!;
    S.map.y = at[1] - 200 / S.map.k;
    await settle();
    await go('page:windgram');
    expect(inSight(at)).toBe(true);
    await go('close', 'open:elfer');
    for (const size of [
      { w: 844, h: 390 },
      { w: 390, h: 844 }
    ]) {
      resize(size);
      await settle();
      expect([mapStage()!.size.w, inSight(at)]).toEqual([size.w, true]);
    }
  });
  it('stays on the way back where the pilot has moved it, as long as the places of the pane are in sight', async () => {
    const back = async (east: number): Promise<readonly [boolean, boolean]> => {
      await open('route', 'route-load:stubai', 'open:elfer');
      const before = view();
      S.map.x += east;
      leaveSections();
      const moved = view();
      await go('leave');
      return [view().join() === moved.join(), view().join() === before.join()];
    };
    expect(await back(1)).toEqual([true, false]);
    expect(await back(900)).toEqual([false, true]);
  });
  it('has the whole route in sight when its pane grows, also after the pilot has moved the map', async () => {
    await open('route', 'route-load:stubai');
    leaveSections();
    await go('route-page:legs');
    expect(S.route.points.filter(at => !inSight(at))).toEqual([]);
  });
  it('has the line of a glide once, as a route when it has become one', async () => {
    await open('open:elfer', 'glide', `tap:${[195_912, 129_480].join()}`, 'glide-at:500');
    const wings = (): number => findAll('[data-id="wing"]').length;
    expect(wings()).toBe(1);
    await go('glide-route');
    expect(wings()).toBe(0);
    await go('leave');
    expect(wings()).toBe(1);
  });
  it('stays in place when a turnpoint is dropped', async () => {
    await open('route', 'route-load:stubai');
    S.map.k *= 3;
    leaveSections();
    await settle();
    const before = view();
    const [x, y] = S.route.points[1]!;
    const drag = openTool()!.take!('turn-1', [x, y])! as Required<MapDrag>;
    drag.move([x + 4, y]);
    drag.end();
    await settle();
    expect([S.route.points[1], view()]).toEqual([[x + 4, y], before]);
  });
  it('has an arrow to the open launch while that is outside', async () => {
    await open('open:elfer');
    const [x, y] = S.site!.at;
    const k = 8;
    const arrowAt = async ([east, south]: Pos): Promise<string | null> => {
      Object.assign(S.map, { x: x - east / k, y: y - south / k, k });
      await settle();
      return has('.direction') ? find('.direction').style.getPropertyValue('--turn') : null;
    };
    const turns = [];
    for (const to of [
      [0, 0],
      [2000, 0],
      [0, 2000],
      [-2000, 0]
    ] as const)
      turns.push(await arrowAt(to));
    expect(turns).toEqual([null, '90deg', '180deg', '270deg']);
  });
});
