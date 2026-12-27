/** Where the map looks: at what was opened, until the pilot moves it. */
import { describe, expect, it } from 'vitest';
import { LOADING } from '@av/feed';
import type { MapDrag } from '@av/map';
import type { Pos } from '@av/pilot';
import { leaveSections } from '../src/core/navigation.ts';
import { S } from '../src/core/state.ts';
import { inSight } from '../src/map/camera.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { openTool } from '../src/map/tools.ts';
import { changed, feed, find, findAll, go, has, open, resize, settle, use } from './app.ts';

describe('the map', () => {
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
