/** The altitudes in the values of the map at a point: the ground, and that of the wind its slider does not tell. */
import { beforeEach, expect, it, vi } from 'vitest';
import { LOADING, ready, type Reading } from '@av/feed';
import { IMPERIAL, type Relief } from '@av/pilot';
import { S } from '@av/state/testing';
import { mapStage } from '../src/map/stage.ts';
import { changed, DESKTOP, feed, FROM, open, pass, PHONE, resize, settle, textOf, use } from './app.ts';
import { pointer } from './hand.ts';

let relief: Reading<Relief>;
let isAtSurface: boolean;
const heights = (metres: number | null): Reading<Relief> => ready({ at: () => metres });
const source = changed({
  relief: () => relief,
  wind: () => ready({ at: () => [5, 0] as const, isAtSurface: () => isAtSurface, from: FROM }),
  field: (id, ...how) =>
    id === 'top' || id === 'rise'
      ? ready({ at: () => (id === 'top' ? 2512 : 1312), from: FROM })
      : feed.field(id, ...how)
});
/** The altitudes below the values at the mouse with some settings of the map. */
async function below(map: Partial<typeof S.map>, settings: Partial<typeof S> = {}): Promise<string | undefined> {
  use(source);
  await open();
  Object.assign(S, settings);
  Object.assign(S.map, { wind: true, layer: 'cover', ...map });
  await settle();
  pointer(mapStage()!.el, 'pointermove', 400, 300, { pointerType: 'mouse', buttons: 0 });
  await settle();
  return textOf('.pointed > small');
}
beforeEach(() => {
  resize(DESKTOP);
  vi.spyOn(mapStage()!.el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, DESKTOP.w, DESKTOP.h));
  relief = heights(1200);
  isAtSurface = false;
});

it('has the ground, and the height above it of a wind above the sea or the top of the lift with a wind there', async () => {
  expect(await below({ height: { kind: 'ground', metres: 500 } })).toBe('▲ 1200 m');
  expect(await below({ height: { kind: 'surface' } })).toBe('▲ 1200 m');
  expect(await below({ height: { kind: 'sea', metres: 2500 } })).toBe('▲ 1200 m+1300 m AGL');
  expect(await below({ height: { kind: 'sea', metres: 900 } })).toBe('▲ 1200 m−300 m AGL');
  expect(await below({ height: { kind: 'top' } })).toBe('▲ 1200 m2510 m MSL');
  expect(await below({ height: { kind: 'top' } }, { above: true })).toBe('▲ 1200 m1310 m AGL');
  /* the Top of lift layer has the same value in the row above */
  expect(await below({ height: { kind: 'top' }, layer: 'top' })).toBe('▲ 1200 m');
  isAtSurface = true;
  expect(await below({ height: { kind: 'top' } })).toBe('▲ 1200 m–');
  expect(await below({ height: { kind: 'sea', metres: 2500 } }, { units: IMPERIAL })).toBe('▲ 3950 ft+4250 ft AGL');
  /* none without the wind */
  expect(await below({ height: { kind: 'sea', metres: 2500 }, wind: false })).toBe('▲ 1200 m');
});

it('keeps the last ground while the heights of a new zoom load, and reads new ones as they arrive under a still mouse', async () => {
  expect(await below({ height: { kind: 'ground', metres: 500 } })).toBe('▲ 1200 m');
  relief = LOADING;
  mapStage()!.draw();
  await pass(50);
  expect(textOf('.pointed > small')).toBe('▲ 1200 m');
  relief = heights(1250);
  mapStage()!.draw();
  await pass(50);
  expect(textOf('.pointed > small')).toBe('▲ 1250 m');
  /* outside the tiles of the last heights, nothing until they load */
  relief = heights(null);
  mapStage()!.draw();
  await pass(50);
  relief = LOADING;
  expect(await below({ height: { kind: 'sea', metres: 2500 } })).toBeUndefined();
  expect(textOf('.pointed > span')).toContain('Wind from W 18 km/h');
  /* the sea */
  relief = heights(0);
  expect(await below({ height: { kind: 'sea', metres: 2500 } })).toBeUndefined();
});

it('has the altitudes at the centre on a phone', async () => {
  resize(PHONE);
  use(source);
  await open();
  Object.assign(S.map, { wind: true, layer: 'cover', height: { kind: 'sea', metres: 2500 } });
  await settle();
  await pass(500);
  expect(textOf('.centred .pointed > small')).toBe('▲ 1200 m+1300 m AGL');
});
