/** A long glide reads the ground, the wind and the airspace as far as its range goes, coarser beyond the ground around its start. */
import { expect, it } from 'vitest';
import { ready, type Feed, type Reading } from '@av/feed';
import { boxAround, GROUND_CELL, kmh, metresPerUnit, type Box, type Pos, type Relief } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { S } from '@av/state';
import { glideNow } from '../src/glide/model.ts';
import { glideStart } from '../src/glide/start.ts';
import { changed, go, open, settle, use } from './app.ts';
import { calmWeek } from './weather.ts';

const FLAT = 1200;
/* the same tiles give the same ground */
const reliefs = new Cache<string, Reading<Relief>>(8);
/** Flat ground in every box that is asked for, and none outside it, as from the tiles of a box. Records the boxes and their cells. */
function flatIn(asked: (readonly [Box, number])[]): Partial<Feed> {
  return {
    relief: (box, cell) => {
      asked.push([box, cell]);
      const [x0, y0, x1, y1] = box;
      return reliefs.of([...box, cell].join(), () =>
        ready({ at: (x, y) => (x >= x0 && x <= x1 && y >= y0 && y <= y1 ? FLAT : null) })
      );
    }
  };
}
/** A 15:1 wing at 45 km/h, `height` m over flat ground beside Elfer in still air, and a goal `km` to the west. */
async function glideWest(km: number, asked: (readonly [Box, number])[] = [], height = 2900): Promise<void> {
  use(changed(flatIn(asked), calmWeek()));
  await open('open:elfer', 'glide');
  await go('glide-wind');
  S.wing = { ...S.wing, ratio: 15, speed: kmh(45), goalHeight: 50 };
  const [x, y] = S.site!.at;
  Object.assign(S.glide, { from: { at: [x + height / 1000, y] as Pos, spot: null }, startHeight: height });
  S.glide.goal = [x - (km * 1000) / metresPerUnit(y), y];
  await settle();
}
it('reaches goals beyond the ground around its start, with real arrival heights', async () => {
  /* the forecast of the test ends short of the goals, so the verdict is incomplete; the heights are not */
  for (const km of [30, 36, 40]) {
    await glideWest(km);
    const { reason, line } = glideNow()!;
    const { alt } = glideStart()!;
    expect([reason, line!.ok], `${km} km`).toEqual(['missing', true]);
    expect(line!.arrivalHeight, `${km} km`).toBeCloseTo(alt - FLAT - (km * 1000) / 15, -2);
  }
});

it('loads coarser ground beyond only for a range or a goal that goes past the ground around its start', async () => {
  const around = (): number => {
    const [x0, , x1] = boxAround(S.site!.at, 26_000);
    return x1 - x0;
  };
  /** Whether it asked for ground coarser than that of a glide, wider than that around its start. */
  const wentFar = (asked: readonly (readonly [Box, number])[]): boolean =>
    asked.some(([[x0, , x1], cell]) => cell > 2 * GROUND_CELL && x1 - x0 > around());
  const near: (readonly [Box, number])[] = [];
  await glideWest(20, near, 600);
  const far: (readonly [Box, number])[] = [];
  await glideWest(36, far);
  expect([wentFar(near), wentFar(far)]).toEqual([false, true]);
});
