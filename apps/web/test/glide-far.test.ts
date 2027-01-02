/** A long glide reads the ground, the wind and the airspace as far as its range goes, coarser beyond the ground around its start. */
import { expect, it } from 'vitest';
import { LOADING, mapReading, ready, type Feed, type Reading } from '@av/feed';
import { boxAround, GROUND_CELL, kmh, metresPerUnit, searchRadius, type Box, type Pos, type Relief } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { S } from '@av/state/testing';
import { glideAt, glideNow } from '../src/glide/model.ts';
import { glideStart } from '../src/glide/start.ts';
import { changed, eachHour, go, open, settle, use } from './app.ts';
import { calm as calmHour, calmWeek } from './weather.ts';

const FLAT = 1200;
/* the same tiles give the same ground */
const reliefs = new Cache<string, Reading<Relief>>(8);
/** A ridge across the way west, `km` from Elfer, that only the fine ground shows; none for null. */
let ridgeKm: number | null = null;
/** The coarse ground is still loading. */
let isCoarseLoading = false;
/**
 * Flat ground in every box that is asked for, as from its tiles, which reach past it: the fine ground by half its width, the coarse one by a
 * quarter. Records the boxes and their cells.
 */
function groundIn(asked: (readonly [Box, number])[]): Partial<Feed> {
  return {
    relief: (box, cell) => {
      asked.push([box, cell]);
      const isFine = cell <= GROUND_CELL;
      if (!isFine && isCoarseLoading) return LOADING;
      const past = (box[2] - box[0]) / (isFine ? 2 : 4);
      const [x0, y0, x1, y1] = [box[0] - past, box[1] - past, box[2] + past, box[3] + past];
      const [ex, ey] = elfer();
      const ridge = isFine && ridgeKm !== null ? ex - (ridgeKm * 1000) / metresPerUnit(ey) : null;
      const at = (x: number, y: number): number | null => {
        if (!(x >= x0 && x <= x1 && y >= y0 && y <= y1)) return null;
        return ridge !== null && Math.abs(x - ridge) < 2 ? FLAT + 3000 : FLAT;
      };
      return reliefs.of([...box, cell, ridge].join(), () => ready({ at }));
    }
  };
}
const elfer = (): Pos => S.site?.at ?? [0, 0];
/** A 15:1 wing at 45 km/h, `height` m over flat ground beside Elfer in still air, and a goal `km` to the west. */
async function glideWest(km: number, asked: (readonly [Box, number])[] = [], height = 2900): Promise<void> {
  use(changed(groundIn(asked), calmWeek()));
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

it('reads the fine ground where its tiles reach past the box around the start', async () => {
  ridgeKm = 30;
  await glideWest(36);
  const { line } = glideNow()!;
  ridgeKm = null;
  expect(line).toMatchObject({ ok: false, contact: expect.anything() });
});
it('has its start while the coarse ground loads, and waits for it', async () => {
  isCoarseLoading = true;
  await glideWest(36);
  const now = [glideStart() !== null, glideNow()];
  isCoarseLoading = false;
  expect(now).toEqual([true, null]);
});
it('knows no verdict for a goal past the ground of its largest search, at any hour', async () => {
  await open('open:elfer');
  const beyond = searchRadius(elfer()) / 1000;
  await glideWest(beyond + 10, [], 6000);
  expect(glideNow()).toMatchObject({ verdict: 'unknown', reason: 'beyond', line: null });
  expect(glideAt(S.t + 3)).toMatchObject({ verdict: 'unknown', reason: 'beyond' });
});
it('has a goal out of reach past that ground if the range ends inside it', async () => {
  await open('open:elfer');
  await glideWest(searchRadius(elfer()) / 1000 + 10, [], 600);
  const calm = calmWeek();
  /* the forecast of the test ends short of the goal: that at the start serves the whole line */
  const along: Feed['along'] = ([at], choice, first) =>
    mapReading(calm.along([at!, at!], choice, first), week => ({ at: (_, ms) => week.at(at!, ms) }));
  use(changed({ ...groundIn([]), along }, calm));
  await settle();
  expect(glideNow()).toMatchObject({ verdict: 'no', reason: 'too-low', line: null });
});
/** A goal past the ground of the largest search, west of a start 2,700 m over the ground: about 40 km in still air, 65 km in a 28 km/h tailwind. */
async function tailwindGoal(headwindFrom: number): Promise<Judged[]> {
  await open('open:elfer');
  const limits = S.limits;
  /* a strong tailwind, in which the start can still be flown */
  S.limits = { wind: kmh(60), gust: kmh(80) };
  try {
    await glideWest(searchRadius(elfer()) / 1000 + 10, [], 2700);
    const week = eachHour((hour, t) => calmHour(hour, { from: t < headwindFrom ? 90 : 270, speed: 28 }));
    const along: Feed['along'] = ([at], choice, first) =>
      mapReading(week.along([at!, at!], choice, first), days => ({ at: (_, ms) => days.at(at!, ms) }));
    use(changed({ ...groundIn([]), along }, week));
    const still = glideNow()!;
    S.glide.isWindless = false;
    await settle();
    return [still, glideNow()!, glideAt(headwindFrom)!];
  } finally {
    S.limits = limits;
  }
}
type Judged = NonNullable<ReturnType<typeof glideAt>>;
it('knows no verdict for a goal past that ground at an hour whose tailwind reaches it, and none in still air or a headwind', async () => {
  const [still, tailwind, headwind] = await tailwindGoal(S.t + 3);
  expect([still, tailwind, headwind]).toMatchObject([
    { verdict: 'no', reason: 'too-low', line: null },
    { verdict: 'unknown', reason: 'beyond', line: null },
    { verdict: 'no', line: null }
  ]);
});
it('has a goal out of reach past that ground if the tailwind line meets a ridge on the way', async () => {
  ridgeKm = 30;
  const [, tailwind] = await tailwindGoal(S.t + 3).finally(() => {
    ridgeKm = null;
  });
  expect(tailwind).toMatchObject({ verdict: 'no', line: null });
});
