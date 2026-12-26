// @vitest-environment happy-dom
/** What is drawn on the map: directions, colours and order. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOADING, mapReading, ready, valueOf, type Airspace, type Feed, type Field, type FieldId } from '@av/feed';
import { Stage } from '@av/map';
import { kmh, RANK, xy } from '@av/pilot';
import type { Hour } from '@av/sky';
import { compass, polar } from '@av/sky/math';
import { drawn, mapStyle } from '@av/tokens';
import { noon } from '../../../packages/pilot/test/noon.ts';
import { assessHour } from '../src/core/assessment.ts';
import { clockNow } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { drawnColours } from '../src/map/colours.ts';
import { textReader, windNow } from '../src/map/fields.ts';
import { launchesInView } from '../src/map/launches.ts';
import { COLOURS } from '../src/map/layers.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { drawShade } from '../src/map/shade.ts';
import { drawClouds } from '../src/map/weather.ts';
import { drawWindMarks } from '../src/map/windmarks.ts';
import { inkOn } from './pens.ts';
import { changed, eventually, NOON, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
type Sheet = Parameters<Stage['sheet']>[0];
const inkIn = (sheet: Sheet) => inkOn(mapStage()!.sheet(sheet).canvas);
type Wind = readonly [east: number, north: number];
const inWind = (wind: Wind): Feed => changed(feed, { wind: () => ready({ at: () => wind }) });
/** Fields with the same value everywhere, or by position. */
const withFields = (fields: Partial<Record<FieldId, Field['at']>>): Feed =>
  changed(feed, {
    field: (id, ...how) => (fields[id] ? ready({ at: fields[id] }) : feed.field(id, ...how))
  });
/** A map of its own around a latitude, 200 px wide and high. */
function sheetOf(lat: number): { readonly stage: Stage; readonly c: CanvasRenderingContext2D } {
  const [x, y] = xy(lat, 11);
  const hands = { tap() {}, longPress() {}, pressMark() {}, isStill: () => true };
  const stage = new Stage({ x, y, k: 1 }, hands, () => {});
  stage.size = { w: 200, h: 200, below: 0 };
  return { stage, c: stage.sheet('lines') };
}
/** Draws the map without a pane, with some settings of the map changed. */
async function show(source: Feed, map: Partial<typeof S.map>): Promise<void> {
  connect(source);
  await phone.walk([]);
  S.still = true;
  Object.assign(S.map, map);
  await phone.settle();
}
afterEach(() => {
  connect(feed);
});

it('moves with keys, and F opens the place in the middle, or adds it to a route', async () => {
  const press = async (key: string, shiftKey = false): Promise<void> => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }));
    await phone.settle();
  };
  await phone.walk([]);
  /* close enough that the edge of the land does not hold the map */
  S.map.k = 4;
  await phone.settle();
  const { x, y } = S.map;
  await press('ArrowRight', true);
  await press('ArrowDown', true);
  expect([S.map.x - x, S.map.y - y]).toEqual([30, 30]);
  await press('f');
  expect(S.pane).toBe('launch');
  await phone.walk(['route']);
  await press('f');
  expect([S.pane, S.route.points.length]).toEqual(['route', 1]);
});

describe('wind', () => {
  const MARKS = { wind: true, marks: true, flow: false, launches: false, rain: false } as const;
  const WINDS: readonly Wind[] = [
    [5, 0],
    [0, 5],
    [-4, -3]
  ];
  it.each(WINDS)('of [%s, %s] has barbs with the shaft against it', async (...wind) => {
    await show(inWind(wind), { ...MARKS, mark: 'barb' });
    const barbs = inkIn('lines').filter(({ kind, width }) => kind === 'stroke' && width === mapStyle.light.barb.width);
    expect(barbs.length).toBeGreaterThan(30);
    for (const { points } of barbs) {
      const [[x0, y0], [x1, y1]] = [points[0]!, points[1]!];
      expect(compass(x1 - x0, y0 - y1)).toBeCloseTo(polar(...wind).from, 4);
    }
  });
  it.each(WINDS)('of [%s, %s] moves the lines with it', async (...wind) => {
    await show(inWind(wind), { ...MARKS, marks: false, flow: true });
    const { points } = inkIn('flow').find(({ kind }) => kind === 'stroke')!;
    expect(points.length).toBeGreaterThan(100);
    const [[x0, y0], [x1, y1]] = [points[0]!, points[1]!];
    expect(compass(x1 - x0, y0 - y1)).toBeCloseTo((polar(...wind).from + 180) % 360, 4);
  });
  it('between two hours is that of the nearest one where the other is not known', () => {
    const at = (t: number) => {
      S.t = t;
      return windNow()!(S.map.x, S.map.y);
    };
    const { t } = S;
    connect(changed(feed, { wind: (_, ms) => ready({ at: () => (ms === clockNow().ms(14) ? null : [4, 0]) }) }));
    expect([13.4, 13.6, 14.4, 14.6].map(at)).toEqual([[4, 0], null, null, [4, 0]]);
    S.t = t;
  });
  it('has the feathers on the other side south of the equator', () => {
    connect(inWind([0, -5]));
    Object.assign(S.map, MARKS, { mark: 'barb' });
    const feathers = (lat: number): number => {
      const { stage, c } = sheetOf(lat);
      drawWindMarks(stage, 'lines', mapStyle.light);
      const { points } = inkOn(c.canvas).find(({ kind }) => kind === 'stroke')!;
      return Math.sign(points.at(-1)![0] - points[0]![0]);
    };
    expect([feathers(47), feathers(-37)]).toEqual([1, -1]);
  });
  it('has numbers beside a barb on the side without feathers', async () => {
    await show(inWind([5, 0]), { ...MARKS, mark: 'barb', numbers: true });
    const numbers = inkIn('top').filter(({ kind, text }) => kind === 'text' && text === '18');
    const feet = inkIn('lines').flatMap(({ kind, points }) => (kind === 'stroke' ? [points[0]!] : []));
    expect(numbers.length).toBeGreaterThan(10);
    for (const { points } of numbers) {
      const [[x, y]] = points as readonly [readonly [number, number]];
      expect(feet.some(foot => x - foot[0] > 10 && x - foot[0] < 30 && Math.abs(y - foot[1]) < 12)).toBe(true);
    }
  });
});

describe('weather', () => {
  it('has a cloud for a storm, a darker one for a severe storm, and only a bolt for dry lightning', async () => {
    const { cloud, severe, bolt, dryBolt } = drawn.storm;
    const colours = async (level: number): Promise<readonly boolean[]> => {
      await show(withFields({ storm: () => level, rain: () => 3 }), { launches: false });
      const fills = new Set(inkIn('lines').flatMap(({ kind, color }) => (kind === 'fill' ? [color] : [])));
      return [cloud, severe, bolt, dryBolt].map(color => fills.has(color));
    };
    expect(await colours(0)).toEqual([false, false, false, false]);
    expect(await colours(1)).toEqual([false, false, false, true]);
    expect(await colours(2)).toEqual([true, false, true, false]);
    expect(await colours(3)).toEqual([false, true, true, false]);
  });
  it('has a sign for every storm that is as wide as the step that the feed gets', async () => {
    const field = vi.fn(feed.field);
    await show(changed(feed, { field }), { layer: 'climb', rain: true, k: 0.9 });
    const [, , , , step] = field.mock.lastCall!;
    expect([step * S.map.k > 8, step * S.map.k < 17]).toEqual([true, true]);
    const { x: cx, y: cy, k } = S.map;
    for (let n = 0; n < 40; n++) {
      /* one cell somewhere in the middle of the map */
      const [x, y] = [cx + ((n * 37) % 90) / k, cy - ((n * 53) % 150) / k];
      const isThere = (at: number, up: number): boolean => at >= x && at < x + step && up >= y && up < y + step;
      await show(withFields({ storm: (at, up) => (isThere(at, up) ? 2 : 0), rain: () => 0 }), { k, launches: false });
      const bolts = inkIn('lines').filter(({ kind, color }) => kind === 'fill' && color === drawn.storm.bolt);
      expect(bolts, `cell ${n}`).toHaveLength(1);
    }
  });
  it('has the sign of a storm at its strongest place', async () => {
    const { x, y, k } = S.map;
    /* severe within 20 px of the middle, a storm within 60 px */
    const storm = (at: number, up: number): number => {
      const away = Math.hypot(at - x, up - y) * k;
      if (away < 20) return 3;
      return away < 60 ? 2 : 0;
    };
    await show(withFields({ storm, rain: () => 0 }), { launches: false });
    const clouds = inkIn('lines').filter(({ kind, color }) => kind === 'fill' && color === drawn.storm.severe);
    expect(clouds).toHaveLength(1);
  });
  it('has clouds where the forecast has them', () => {
    const { stage, c } = sheetOf(47);
    const [middle] = xy(47, 11);
    drawClouds(stage, ready({ at: x => (x < middle ? 1 : 0) }));
    const clouds = inkOn(c.canvas).filter(({ kind, color }) => kind === 'fill' && color === drawn.cloud.fill);
    expect(clouds.length).toBeGreaterThan(2);
    for (const { points } of clouds) expect(Math.min(...points.map(([x]) => x))).toBeLessThan(stage.size.w / 2);
  });
  it('colours the current hour, and half an hour later a mix with the next one', async () => {
    await show(feed, { layer: 'climb' });
    expect(drawnColours()!.key).toContain(`|${NOON}|`);
    S.t = NOON + 0.5;
    await phone.settle();
    expect(drawnColours()!.key).toMatch(new RegExp(`\\|${NOON}\\|.*,0\\.5,`));
  });
  it('keeps the colours of the last hour only for a moment while the next one loads, and never those of another day', async () => {
    const onlyNoon = changed(feed, {
      field: (id, ms, ...how) => (ms === clockNow().ms(NOON) ? feed.field(id, ms, ...how) : LOADING)
    });
    const isDrawn = (): boolean => drawnColours() !== null;
    await show(onlyNoon, { layer: 'climb' });
    S.t = NOON + 1;
    await phone.settle();
    expect(isDrawn()).toBe(true);
    await eventually(() => {
      expect(isDrawn()).toBe(false);
    });
    S.t = NOON;
    await phone.settle();
    expect(isDrawn()).toBe(true);
    S.t = NOON + 24;
    await phone.settle();
    expect(isDrawn()).toBe(false);
  });
  it('tags the highest values and the lowest ones', async () => {
    const { x } = S.map;
    await show(withFields({ top: at => 2000 + (at - x) }), { layer: 'top', peaks: true, launches: false });
    const tops = (color: string): readonly number[] =>
      inkIn('top').flatMap(ink => (ink.color === color ? ink.points.map(([px]) => px) : []));
    const { high, low } = drawn.peak;
    expect(Math.min(...tops(high))).toBeGreaterThan(Math.max(...tops(low)));
  });
});

it.each(COLOURS)('has a legend for the layer %s, named with its visible words', async id => {
  expect(await phone.walk([`layer:${id}`])).toEqual([]);
  expect(phone.root.querySelector('.key b')?.textContent).toMatch(/[a-z]/);
});
describe('the number of a layer', () => {
  const numbersAt = (selector: string): readonly (string | null)[] =>
    [...root.querySelectorAll(selector)].map(({ textContent }) => textContent);
  it('at a launch and in the picker is the wind at the height of the layer', async () => {
    const strongAloft: Feed['wind'] = height =>
      ready({ at: () => [kmh('metres' in height && height.metres === 3000 ? 60 : 10), 0] });
    await show(changed(feed, { wind: strongAloft }), { layer: 'speed', height: { kind: 'sea', metres: 3000 } });
    const numbers = numbersAt('.mark-pin[data-form=value] b');
    expect([numbers.length > 2, new Set(numbers)]).toEqual([true, new Set(['60'])]);
    await phone.go('layers');
    expect(numbersAt('[data-act="layer:speed"] .thumb-value')).toEqual(['60']);
  });
  it('is the base of the cumulus, like the colours, also above a lower closed layer', async () => {
    const spot = launchesInView()[0]!.spot;
    const hour = noon({
      wet: [[2000, 2400]],
      cover: { all: 1, low: 1, mid: 0, high: 0 },
      lift: { top: 3000, climb: 1.5, base: 3000, cloudTop: null, clouds: 'cumulus' }
    });
    const textOf = (lift: Partial<Hour['lift']>) =>
      textReader('base')(assessHour(spot, { hour: { ...hour, lift: { ...hour.lift, ...lift } } }), spot);
    expect([textOf({}), textOf({ clouds: 'none' }), textOf({ clouds: null })]).toEqual(['3,000', '–', '?']);
  });
});
it('draws low airspace stronger than high airspace, in colours for the ground below it', async () => {
  const [zone] = valueOf(feed.airspace([0, 0, 1e6, 1e6]))!;
  const zoneFrom = (kind: Airspace['kind'], metres: number): Airspace => ({
    ...zone!,
    kind,
    floor: { ...zone!.floor, metres }
  });
  await show(changed(feed, { airspace: () => ready([zoneFrom('ctl', 0), zoneFrom('nogo', 3000)]) }), {
    airspace: true
  });
  const area = (kind: 'ctl' | 'nogo', look: 'light' | 'dark' = 'light') =>
    inkIn('lines').find(ink => ink.kind === 'fill' && ink.color === mapStyle[look].airspace[kind].color)?.opacity;
  expect([area('ctl'), area('nogo')]).toEqual([drawn.zone.low.fill, drawn.zone.high.fill]);
  S.theme = 'sat';
  await phone.settle();
  expect([area('ctl', 'light'), area('ctl', 'dark')]).toEqual([undefined, drawn.zone.low.fill]);
  /* a coloured layer covers the dark land */
  S.map.layer = 'climb';
  await phone.settle();
  expect([area('ctl', 'light'), area('ctl', 'dark')]).toEqual([drawn.zone.low.fill, undefined]);
});

it('is hatched where a layer or the rain has no value, but not where there is no lift', async () => {
  const hatched = async (map: Partial<typeof S.map>, fields: Parameters<typeof withFields>[0]): Promise<boolean> => {
    await show(withFields(fields), { rain: false, cloud: false, wind: false, ...map });
    return inkIn('lines').some(({ color }) => color === drawn.noData.color);
  };
  const west = (x: number): number | undefined => (x > S.map.x ? undefined : 3);
  expect(await hatched({ layer: 'gust' }, { gust: () => 3 })).toBe(false);
  expect(await hatched({ layer: 'gust' }, { gust: west })).toBe(true);
  expect(await hatched({ layer: 'top' }, { top: () => null })).toBe(false);
  expect(await hatched({ layer: 'call' }, { rain: west })).toBe(false);
  expect(await hatched({ layer: 'call', rain: true }, { rain: west })).toBe(true);
});
it('is shaded outside of the saved areas while there is no signal', () => {
  const { stage, c } = sheetOf(47);
  const shadesWith = (online: boolean): number => {
    const drawImage = vi.fn();
    Object.assign(c, { drawImage });
    connect(changed(feed, { online }));
    drawShade(stage, mapStyle.light);
    return drawImage.mock.calls.length;
  };
  expect([shadesWith(true), shadesWith(false)]).toEqual([0, 1]);
});

it('has a picture of the land for the 3D view, on which others draw in px', () => {
  const { x, y } = S.map;
  const picture = mapStage()!.land!.picture!([x - 50, y - 50, x + 50, y + 50], 200) as HTMLCanvasElement;
  const pen = picture.getContext('2d')!;
  pen.beginPath();
  pen.moveTo(10, 20);
  pen.lineTo(30, 40);
  pen.stroke();
  expect(inkOn(picture).at(-1)!.points).toEqual([
    [10, 20],
    [30, 40]
  ]);
});
it('gives the launches in limits their marks first', async () => {
  await phone.walk([]);
  const ranks = launchesInView().map(({ assessment }) => RANK[assessment.call.verdict]);
  expect(new Set(ranks).size).toBeGreaterThan(1);
  expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
});
it('is clear without a signal only over areas that reach the hour', () => {
  const { stage } = sheetOf(47);
  const at = vi.spyOn(stage, 'at');
  const area = { ...valueOf(feed.areas())!.list[0]!, share: 1, made: clockNow().ms(0), days: 2 };
  connect(changed(feed, { online: false, areas: () => ready({ ...valueOf(feed.areas())!, list: [area] }) }));
  const cutsAt = (t: number): number => {
    S.t = t;
    at.mockClear();
    drawShade(stage, mapStyle.light);
    return at.mock.calls.length;
  };
  expect([cutsAt(NOON) > 0, cutsAt(4 * 24 + NOON)]).toEqual([true, 0]);
});
it('has the open launch first, then saved ones, then the others by their call', async () => {
  await phone.walk([]);
  const names = (): readonly string[] => launchesInView().map(({ spot }) => spot.id);
  const [best, second, ...others] = names();
  S.saved = [launchesInView().find(({ spot }) => spot.id === others.at(-1))!.spot];
  await phone.go(`open:${second}`);
  expect(names().slice(0, 3)).toEqual([second, others.at(-1), best]);
  /* also if the list of launches does not have it any more */
  const all = feed.launches;
  connect(changed(feed, { launches: view => mapReading(all(view), list => list.filter(({ id }) => id !== second)) }));
  await phone.settle();
  expect(names()[0]).toBe(second);
  S.saved = [];
});
it('a tap ends the naming of a place, and opens no other one', async () => {
  const { x, y } = S.map;
  await phone.walk([`here:${x},${y}`, 'save', 'rename']);
  const site = S.site!;
  expect(S.naming).toBe(true);
  await phone.go(`tap:${x + 60},${y + 60}`);
  expect([S.naming, S.site?.id]).toEqual([false, site.id]);
});
