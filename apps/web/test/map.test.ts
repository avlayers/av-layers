/** What is on the map: directions, colours, signs, and the order of the launches. */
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
import { Stage } from '@av/map';
import { kmh, xy } from '@av/pilot';
import { perObject } from '@av/air/cache';
import { compass, polar } from '@av/air/math';
import { clockNow, invalidate, S } from '@av/state';
import { drawn, land, landNames, mapStyle } from '@av/tokens';
import { drawnColours } from '../src/map/colours.ts';
import { valueReader, windNow } from '../src/map/fields.ts';
import { launchesInView } from '../src/map/launches.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { drawShade } from '../src/map/shade.ts';
import { drawBarbs } from '../src/map/windmarks.ts';
import { spotById } from '../src/places/known.ts';
import {
  changed,
  DESKTOP,
  feed,
  find,
  findAll,
  FROM,
  fullFeed,
  go,
  nameOf,
  NOON,
  open,
  pass,
  resize,
  settle,
  textOf,
  textsOf,
  use
} from './app.ts';
import { pointer } from './hand.ts';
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

it('has its values at the mouse in the wide layout, through presses, drags and wheel zooms, but not over a mark or off the map', async () => {
  resize(DESKTOP);
  vi.spyOn(mapStage()!.el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, DESKTOP.w, DESKTOP.h));
  const valuesAfter = async (type: string, on: Element = mapStage()!.el, buttons = 0): Promise<string | undefined> => {
    pointer(on, type, 400, 300, { pointerType: 'mouse', buttons });
    await settle();
    return textOf('.pointed');
  };
  let climb = 2.4;
  await show(withFields({ climb: () => climb }), { layer: 'climb' });
  expect(await valuesAfter('pointermove')).toBe('2.4 m/s');
  expect(await valuesAfter('pointermove', find('[data-mark]'))).toBeUndefined();
  /* a press or a wheel zoom keeps the ground under the mouse, so the values stay; a drag reads where the mouse is */
  for (const type of ['pointerdown', 'wheel'])
    expect([await valuesAfter('pointermove'), await valuesAfter(type)], type).toEqual(['2.4 m/s', '2.4 m/s']);
  expect(await valuesAfter('pointermove', mapStage()!.el, 1)).toBe('2.4 m/s');
  /* a leave in the same frame cancels the queued hover update */
  pointer(mapStage()!.el, 'pointermove', 400, 300, { pointerType: 'mouse', buttons: 0 });
  pointer(mapStage()!.el, 'pointerleave', 400, 300, { pointerType: 'mouse', buttons: 0 });
  await settle();
  expect(textOf('.pointed')).toBeUndefined();
  expect(await valuesAfter('pointermove')).toBe('2.4 m/s');
  climb = 3.1; /* a thrown map or a wheel zoom draws other ground under a still mouse */
  mapStage()!.draw(); /* alone, with no render of the app */
  await pass(50);
  expect(textOf('.pointed')).toBe('3.1 m/s');
  /* a drag holds the pointer past the map's edge: nothing is read there */
  pointer(mapStage()!.el, 'pointermove', DESKTOP.w + 40, 300, { pointerType: 'mouse', buttons: 1 });
  await settle();
  expect(textOf('.pointed')).toBeUndefined();
  pointer(mapStage()!.el, 'pointerup', DESKTOP.w + 40, 300, { pointerType: 'mouse', buttons: 0 });
  await settle();
  await show(inWind([5, 0]), { wind: true });
  expect(await valuesAfter('pointermove')).toBe('Wind from W 18 km/h');
  /* the unit once, and none for nothing */
  const fields = { cover: () => 0.4, ridge: () => 0, top: () => 2512 };
  const texts = [];
  for (const layer of ['cover', 'ridge', 'top'] as const) {
    await show(withFields(fields), { layer });
    texts.push(await valuesAfter('pointermove'));
  }
  expect(texts).toEqual(['40%', '–', '2510 m MSL']);
  /* a longer flight than XC files hold */
  for (const [metres, text] of [
    [536_000, '536 km'],
    [540_000, '540+ km']
  ] as const) {
    await show(changed({ xc: () => ready({ at: () => metres, from: FROM }) }), { layer: 'xc' });
    expect(await valuesAfter('pointermove')).toBe(text);
  }
});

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
  it('and the values of a layer between two hours are between theirs, as the colours are', async () => {
    await open();
    const gusts = new Map([10, 20, null].map((gust, i) => [clockNow().ms(13 + i), gust]));
    use(changed({ field: (_, ms) => ready({ at: () => gusts.get(ms), from: FROM }) }));
    const at = (t: number) => {
      S.t = t;
      return valueReader('gust')!(S.map.x, S.map.y);
    };
    expect([13, 13.4, 14.4, 14.6].map(at)).toEqual([10, 14, 20, null]);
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
    expect(drawnColours()!.at).toBe(NOON);
    S.t = NOON + 0.5;
    await settle();
    expect(drawnColours()!.at).toBe(NOON + 0.5);
  });
  it('read each hour once, whatever else loads', async () => {
    let reads = 0;
    const counted = perObject((field: Field) => ({
      ...field,
      at(...at: Parameters<Field['at']>) {
        reads++;
        return field.at(...at);
      }
    }));
    await show(changed({ field: (...how) => mapReading(feed.field(...how), counted) }), { layer: 'top' });
    const readsAt = async (t: number): Promise<number> => {
      const before = reads;
      S.t = t;
      invalidate();
      await settle();
      return reads - before;
    };
    expect(await readsAt(NOON)).toBe(0);
    const first = await readsAt(NOON + 1);
    /* only the hatching, whose places are farther apart */
    expect(await readsAt(NOON)).toBeLessThan(first / 4);
    expect(await readsAt(NOON + 0.5)).toBeLessThan(first / 4);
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
  it('are hatched where the drawn wind has no value, but not where it is calm or below the ground', async () => {
    const isHatched = async (wind: Wind | null | undefined, map: Partial<typeof S.map>): Promise<boolean> => {
      const half: Feed['wind'] = () => ready({ at: x => (x > S.map.x ? wind : [0, 0]), from: FROM });
      await show(changed({ wind: half }), { wind: true, height: { kind: 'sea', metres: 1500 }, ...map });
      return inkIn('lines').some(({ color }) => color === drawn.noData.color);
    };
    for (const map of [{ layer: 'top' }, { layer: 'top', marks: true }, { layer: 'speed', wind: false }] as const)
      expect([await isHatched(undefined, map), await isHatched(null, map), await isHatched([0, 0], map)]).toEqual([
        true,
        false,
        false
      ]);
    expect(await isHatched(undefined, { layer: 'top', wind: false })).toBe(false);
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
    await show(changed({ wind: strongAloft }), {
      layer: 'speed',
      numbers: true,
      height: { kind: 'sea', metres: 3000 }
    });
    expect(speeds()).toEqual(new Set(['60']));
    await go('layers');
    expect(textOf('[data-act="layer:speed"] .thumb-value')).toBe('60');
    /* at the surface every launch has its own wind */
    await show(changed({ wind: strongAloft }), { layer: 'speed', numbers: true, height: { kind: 'surface' } });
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
    use(changed({ online, savesAreas: true, areas: () => ready({ ...areas, list: [area] }) }));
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
  it('have a name with the verdict, and with the value of the layer and its unit', async () => {
    await open('layer:top');
    const spoken = nameOf('.mark-pin[data-id=elfer]');
    expect(spoken).toMatch(/^Elfer, In limits, Top of lift \d+ m MSL$/);
  });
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
  it('without an hour are points, except those with a forecast on another part of the screen, or open before, or saved', async () => {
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
    /* other hours have map data in between */
    use(feed);
    await go('open:bergeralm', 'close');
    use(changed({ launchHours: () => unserved('map-days') }));
    await settle();
    expect(known().toSorted()).toEqual(['bergeralm', 'elfer']);
    S.saved = [spotById('patscherkofel')!];
    await settle();
    expect(known().toSorted()).toEqual(['bergeralm', 'elfer', 'patscherkofel']);
  });
});
