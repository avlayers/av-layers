/** Wind speeds on the barbs of the map, alone or with values of a coloured layer. */
import { expect, it } from 'vitest';
import { LOADING, ready, type Feed } from '@av/feed';
import { clockNow, endScrub, S, scrubTo, startScrub } from '@av/state/testing';
import { mapStyle } from '@av/tokens';
import { surfaceNow } from '../src/map/fields.ts';
import { mapStage } from '../src/map/stage.ts';
import { changed, FROM, go, NOON, open, settle, use } from './app.ts';
import { inkOn } from './pens.ts';

const inkOnMap = () => inkOn(mapStage()!.sheet('top').canvas);
async function show(wind: Feed['wind'], map: Partial<typeof S.map> = {}): Promise<void> {
  use(changed({ wind, field: () => ready({ at: () => 2.4, from: FROM }) }));
  await open();
  Object.assign(S.map, { wind: true, marks: true, flow: false, launches: false, speeds: true }, map);
  await settle();
}
const numbers = () => inkOnMap().flatMap(({ text }) => (text && /^\d+(?:\.\d+)?$/.test(text) ? [text] : []));
it('labels the sampled vector before feather rounding, with and without trails', async () => {
  const forecast: Feed['wind'] = (height, ms) =>
    ms === clockNow().ms(NOON)
      ? ready({ at: () => (height.kind === 'surface' ? [3, 4] : [0, 10]), from: FROM })
      : LOADING;
  await show(forecast, { speeds: false });
  expect(numbers()).toEqual([]);
  await go('drawn:speeds');
  expect(numbers().length).toBeGreaterThan(10);
  expect(new Set(numbers())).toEqual(new Set(['18']));
  await go('drawn:flow', 'unit:wind,mph');
  expect(new Set(numbers())).toEqual(new Set(['11']));
  S.map.height = { kind: 'sea', metres: 3000 };
  await go('unit:wind,m/s');
  expect(new Set(numbers())).toEqual(new Set(['10.0']));
  await go('drawn:marks');
  expect(numbers()).toEqual([]);
  await go('drawn:marks', 'over:wind');
  expect(numbers()).toEqual([]);
  await go('over:wind');
  S.t = NOON + 1;
  await settle();
  expect(numbers()).toEqual([]);
});
it('changes the TOL barbs, speeds and surface flag together during a drag', async () => {
  const wind: Feed['wind'] = (_, ms) => {
    if (ms === clockNow().ms(NOON)) return ready({ at: () => [5, 0], from: FROM });
    if (ms === clockNow().ms(NOON + 1)) return ready({ at: () => [-10, 0], isAtSurface: () => true, from: FROM });
    return LOADING;
  };
  await show(wind, { height: { kind: 'top' }, flow: true });
  S.hasNoMotion = false;
  startScrub();
  try {
    const at = (hour: number) => {
      scrubTo(0, NOON + hour);
      mapStage()!.draw();
      const shafts = inkOnMap().filter(one => one.kind === 'stroke' && one.color === mapStyle.light.barb.color);
      const signs = new Set(shafts.map(({ points }) => Math.sign(points[1]![0] - points[0]![0])));
      return [[...signs], [...new Set(numbers())], surfaceNow()(S.map.x, S.map.y)];
    };
    expect(at(0.4)).toEqual([[-1], ['18'], false]);
    expect(at(0.485)).toEqual([[-1], ['18'], false]);
    expect(at(0.495)).toEqual([[-1], ['18'], false]);
    expect(at(0.5)).toEqual([[1], ['36'], true]);
    expect(at(0.6)).toEqual([[1], ['36'], true]);
    expect(at(1.8)).toEqual([[], [], false]);
    expect(at(0.4)).toEqual([[-1], ['18'], false]);
  } finally {
    endScrub();
  }
});

it('keeps speeds distinct from field values and draws each speed only once', async () => {
  const source: Feed['wind'] = () => ready({ at: () => [5, 0], from: FROM });
  await show(source, { layer: 'climb', numbers: true });
  for (const theme of ['stone', 'sat'] as const) {
    S.theme = theme;
    await settle();
    expect(new Set(numbers())).toEqual(new Set(['18', '2.4']));
    const ink = inkOnMap();
    expect(ink.find(one => one.text === '18')?.color).toBe(mapStyle.dark.number.color);
    expect(ink.find(one => one.text === '2.4')?.color).toBe(mapStyle.light.number.color);
  }
  for (const layer of ['call', 'speed'] as const) {
    await show(source, { layer });
    const speeds = numbers();
    expect(speeds.length).toBeGreaterThan(10);
    await go('drawn:numbers');
    expect(numbers()).toEqual(speeds);
  }
});
it('keeps low wind values beside calm rings even when other winds have feathers', async () => {
  const mixed: Feed['wind'] = () => ready({ at: x => (x < S.map.x ? [1, 0] : [5, 0]), from: FROM });
  for (const layer of ['call', 'speed'] as const) {
    await show(mixed, { layer });
    expect(new Set(numbers())).toEqual(new Set(['18']));
    await go('drawn:numbers');
    expect(new Set(numbers())).toEqual(new Set(['4', '18']));
  }
});
it('keeps decimal speeds clear of neighbouring feathers at dense zooms', async () => {
  await show(() => ready({ at: () => [10, 0], from: FROM }));
  await go('unit:wind,m/s');
  for (const k of [1.44, 1.82]) {
    S.map.k = k;
    await settle();
    const ink = inkOnMap();
    const labels = ink.filter(one => one.text === '10.0');
    const shafts = ink.filter(one => one.kind === 'stroke' && one.color === mapStyle.light.barb.color);
    expect(labels.length).toBeGreaterThan(5);
    for (const label of labels) {
      const [left, base] = label.points[0]!;
      /* Four 7 px characters and their halo. */
      const overlaps = shafts.some(one =>
        one.points.slice(1).some(([x, y]) => Math.abs(x - left) < 16 && Math.abs(y - (base - 4)) < 8)
      );
      expect(overlaps).toBe(false);
    }
  }
});
it('leaves calm rings unlabelled and omits missing or invalid winds', async () => {
  for (const wind of [[1, 0], null, [NaN, 0]] as const) {
    await show(() => ready({ at: () => wind, from: FROM }));
    expect(numbers()).toEqual([]);
    const strokes = inkOnMap().filter(ink => ink.kind === 'stroke' && ink.color === mapStyle.light.barb.color);
    expect(strokes.length > 0).toBe(wind?.[0] === 1);
  }
});
