// @vitest-environment happy-dom
/** What the map keeps in view while a pane is open. */
import { afterEach, expect, it } from 'vitest';
import { LOADING } from '@av/feed';
import type { Pos } from '@av/pilot';
import { connect } from '../src/core/feed.ts';
import { drawNow, render } from '../src/core/frames.ts';
import { beforeDraw } from '../src/core/run.ts';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { inSight } from '../src/map/camera.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { barHeight } from '../src/parts/pane/index.ts';
import { isMoving } from '../src/parts/pane/motion.ts';
import { furnish } from './pens.ts';
import { changed, eventually, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed } = phone;
const groundless = changed(feed, { relief: () => LOADING });
afterEach(() => {
  connect(feed);
});
const view = (): readonly number[] => [S.map.x, S.map.y, S.map.k];
/** A glide from Elfer before its terrain has loaded. The camera moves without animation, so a test sees its goal. */
async function openGlide(): Promise<void> {
  await phone.walk(['open:elfer']);
  S.still = true;
  await phone.settle();
  connect(groundless);
  await phone.go('glide');
}

it('shows the range of a glide once the terrain has loaded', async () => {
  await openGlide();
  const before = view();
  await phone.settle();
  expect(view()).toEqual(before);
  connect(feed);
  await phone.settle();
  expect(view()).not.toEqual(before);
});
it('keeps the position of the map if the pilot has moved it', async () => {
  await openGlide();
  S.map.x += 20;
  S.frame = null;
  const his = view();
  connect(feed);
  await phone.settle();
  expect(view()).toEqual(his);
});
it('resets the framing when another pane opens', async () => {
  await openGlide();
  connect(feed);
  await phone.settle();
  expect(S.frame).not.toBeNull();
  await phone.go('board');
  expect(S.frame).toBeNull();
});
it('keeps the open launch in view while its pane grows', async () => {
  await phone.walk([]);
  S.still = true;
  await phone.go('open:elfer');
  const { at } = S.site!;
  S.map.y = at[1] - 200 / S.map.k;
  const his = view();
  await phone.settle();
  expect([inSight(at), view()]).toEqual([true, his]);
  await phone.go('page:windgram');
  expect(inSight(at)).toBe(true);
});
it('brings the open launch into view when the phone is turned', async () => {
  const turn = (w: number, h: number): void => {
    furnish(w, h);
    Object.assign(frame, { w, h });
    render();
    drawNow();
  };
  await phone.walk([]);
  S.still = true;
  await phone.go('open:elfer');
  const { at } = S.site!;
  /* in the upper part of the map */
  S.map.y = at[1] + 120 / S.map.k;
  await phone.settle();
  expect(inSight(at)).toBe(true);
  turn(844, 390);
  expect([mapStage()!.size.w, inSight(at)]).toEqual([844, true]);
  turn(390, 844);
  expect([mapStage()!.size.w, inSight(at)]).toEqual([390, true]);
});
it('draws once more when the pane has come to rest, because its buttons have moved', async () => {
  await phone.walk([]);
  const wereMoving: boolean[] = [];
  beforeDraw(() => wereMoving.push(isMoving()));
  await phone.go('open:elfer');
  expect(wereMoving.at(-1)).toBe(true);
  await eventually(() => {
    expect(wereMoving.at(-1)).toBe(false);
  });
});
it('points to the open launch while it is outside of the map', async () => {
  await phone.walk([]);
  S.still = true;
  await phone.go('open:elfer');
  const [x, y] = S.site!.at;
  const k = 8;
  const arrow = (): HTMLElement | null => phone.root.querySelector('.direction');
  const turns = [];
  const show = async (at: Pos): Promise<void> => {
    Object.assign(S.map, { x: at[0], y: at[1], k });
    await phone.settle();
  };
  await show([x, y]);
  for (const [east, south] of [
    [2000, 0],
    [0, 2000],
    [-2000, 0]
  ] as const) {
    expect(arrow()).toBeNull();
    await show([x - east / k, y - south / k]);
    turns.push(arrow()!.style.getPropertyValue('--turn'));
    await show([x, y]);
  }
  expect(turns).toEqual(['90deg', '180deg', '270deg']);
});
it('covers no part of the map for the time bar if the pane has none', async () => {
  await phone.walk(['frame']);
  expect(barHeight()).toBe(0);
});
it('shows the time of a turnpoint if there is space for it', async () => {
  await phone.walk(['route']);
  S.still = true;
  await phone.go('route-load:stubai');
  S.map.k = 1;
  const [x, y] = [S.map.x, S.map.y];
  S.route.points = [
    [x - 150, y + 90],
    [x, y],
    [x + 40, y]
  ];
  S.frame = null;
  await phone.settle();
  const side = (id: string) => phone.root.querySelector(`[data-id=${id}]`)?.getAttribute('data-side');
  expect([side('turn-1'), side('turn-2')]).toEqual(['left', 'right']);
});
