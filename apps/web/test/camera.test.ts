/** Where the map looks: at what was opened, until the pilot moves it. */
import { describe, expect, it, vi } from 'vitest';
import { LOADING } from '@av/feed';
import type { MapDrag } from '@av/map';
import type { Pos } from '@av/pilot';
import { heights } from '@av/tokens';
import { barsName } from '../src/core/bars.ts';
import { leaveSections } from '../src/core/navigation.ts';
import { act } from '../src/core/run.ts';
import { S } from '../src/core/state.ts';
import { inSight } from '../src/map/camera.ts';
import { launchesInView } from '../src/map/launches.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { openTool } from '../src/map/tools.ts';
import { changed, DESKTOP, feed, find, findAll, go, has, open, pass, resize, settle, use } from './app.ts';

describe('the map', () => {
  const view = (): readonly number[] => [S.map.x, S.map.y, S.map.k];
  /** Panes have the height that this returns, px. The page has no notch. */
  const panesAre = (height: () => number) =>
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.className === 'safe-top' ? 0 : height();
    });
  it('shows the range of a glide once the terrain has loaded, unless the pilot has gone on', async () => {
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
    expect(await isMoved(() => act('tap:195912,129480'))).toBe(false);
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
  it('keeps the open launch free when the higher pane of its airspace opens', async () => {
    await open('open:elfer');
    const { at } = S.site!;
    /* at the lower edge of what is in sight */
    for (let down = 400; !inSight(at); down -= 10) S.map.y = at[1] - down / S.map.k;
    await settle();
    panesAre(() => 420);
    await go('zone:');
    expect(inSight(at)).toBe(true);
  });
  it('is where it was once a page is closed that had pushed it away, unless the pilot has moved it', async () => {
    const PAGES = [
      [['route', 'route-load:stubai'], 'route-page:legs', 'route-page:', 420],
      [['open:elfer'], 'page:windgram', 'lower', 330]
    ] as const;
    for (const [acts, page, end, height] of PAGES)
      for (const isMoved of [false, true]) {
        panesAre(() => (S.page ? height : 200));
        await open(...acts);
        if (S.site) S.map.y = S.site.at[1] + 60 / S.map.k;
        await settle();
        const before = view();
        await go(page);
        const pushed = view();
        expect(pushed, page).not.toEqual(before);
        if (isMoved) act('zoom:1');
        await settle();
        const own = view();
        await go(end);
        const isBack = view().every((value, i) => Math.abs(value - before[i]!) < 1e-6);
        expect([S.page, isBack, own.join() === pushed.join()], page).toEqual([null, !isMoved, !isMoved]);
      }
  });
  it('does not go back under another pane of the same height', async () => {
    resize(DESKTOP);
    panesAre(() => (S.page === 'legs' ? 700 : 200));
    await open('route', 'route-load:stubai');
    /* its end is just below the pane */
    const [x, y] = S.route.points.at(-1)!;
    Object.assign(S.map, { x: x - 480 / S.map.k, y: y + 60 / S.map.k });
    await settle();
    const before = view();
    await go('route-page:legs');
    const pushed = view();
    await go('open:elfer');
    expect([pushed.join() === before.join(), view().join() === before.join()]).toEqual([false, false]);
  });
  it('keeps a new turnpoint free of the buttons beside it', async () => {
    panesAre(() => (S.route.points.length > 1 ? 320 : 80));
    await open('route');
    const stage = mapStage()!;
    const spot = (x: number, y: number): string => stage.toWorld(x, y).join();
    await go(`tap:${spot(180, 300)}`, `tap:${spot(340, 330)}`);
    const [x] = stage.at(...S.route.points[1]!);
    expect(stage.size.w - x).toBeGreaterThanOrEqual(heights.rim + heights.hit + 16);
  });
  it('does not count a launch behind the buttons as in sight, which are lower on a phone with a notch', async () => {
    await open('open:elfer');
    const { at } = S.site!;
    S.map.y -= (90 - mapStage()!.at(...at)[1]) / S.map.k;
    const isSeenBelow = (notch: number): boolean => {
      resize({ w: 390, h: 801 + notch });
      const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(notch);
      const isSeen = inSight(at);
      height.mockRestore();
      return isSeen;
    };
    expect([isSeenBelow(0), isSeenBelow(59)]).toEqual([true, false]);
  });
  it('does not count a launch behind the altitude or the legend as in sight, or one whose mark or name is cut off', async () => {
    await open();
    const stage = mapStage()!;
    const floor = stage.size.h - stage.size.below;
    const seen = (): readonly boolean[] =>
      (
        [
          [30, 300],
          [80, 300],
          [200, floor - 50],
          [200, floor - 100]
        ] as const
      ).map(([x, y]) => inSight(stage.toWorld(x, y)));
    expect(seen()).toEqual([false, true, false, true]);
    S.map.wind = true;
    await go('layer:top');
    expect(seen()).toEqual([false, false, false, false]);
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
  it('stays while a route is laid, also if its pane covers an earlier point, and shows all of it with a page', async () => {
    const laid = async (downs: readonly number[], ...acts: readonly string[]): Promise<boolean> => {
      resize({ w: 390, h: 844 });
      await open('route');
      /* away from the southern edge of the terrain */
      S.map.y -= 400 / S.map.k;
      const { x, y, k } = S.map;
      for (const down of downs) await go(`tap:${x},${y + down / k}`);
      await go(...acts);
      const before = view();
      /* less room on a phone that is turned, as above a higher pane */
      resize({ w: 844, h: 390 });
      await settle();
      expect(inSight(S.route.points.at(-1)!)).toBe(true);
      return view().join() === before.join();
    };
    const [covered, free] = [280, -100];
    expect(await laid([covered, free])).toBe(true);
    expect(await laid([free, covered])).toBe(false);
    expect(await laid([covered, free], 'route-page:legs')).toBe(false);
  });
  it('moves by the least way to a place that is covered', async () => {
    await open('open:elfer');
    const [, y] = S.site!.at;
    S.map.y = y - 200 / S.map.k;
    await settle();
    await go('page:windgram');
    S.map.y -= 2 / S.map.k;
    expect(inSight(S.site!.at)).toBe(false);
  });
  it('rests below a pane that hides it: it keeps its section and loads nothing', async () => {
    await open('layer:top', 'open:elfer', 'page:windgram');
    S.map.x += 60;
    leaveSections();
    await settle();
    const before = view();
    await go('step');
    const field = vi.fn(feed.field);
    use(changed({ field }));
    S.t++;
    await settle();
    expect([view(), field.mock.calls.length]).toEqual([before, 0]);
    await go('step');
    expect([view(), field.mock.calls.length > 0]).toEqual([before, true]);
  });
  it('stays at a place that was found by its name when its pane closes', async () => {
    await open('show:search', 'go-town:47.26,11.39,Innsbruck');
    const there = view();
    await go('close');
    expect(view()).toEqual(there);
  });
  it('does not return to a place that loads after the pilot has moved on', async () => {
    await open();
    use(changed({ spot: () => LOADING }));
    const { x, y } = S.map;
    await go(`here:${x + 50},${y + 20}`);
    expect(S.requested).not.toBeNull();
    mapStage()!.drag(900, 0);
    await pass(300);
    const there = view();
    use(feed);
    await settle();
    expect([S.requested, view()]).toEqual([null, there]);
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
  it('has marks without an action for a pane that is covered, so what is below them can be tapped', async () => {
    await open('route', 'route-load:stubai');
    const start = (): string | undefined => find('.map [data-id=turn-0]').dataset['mark'];
    expect(start()).toBeDefined();
    await go('open:elfer');
    expect(start()).toBeUndefined();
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

it('marks the launch whose hours the time bar has, while none is open', async () => {
  const marked = (): readonly (string | null)[] => findAll('.mark-pin[data-bars]').map(({ dataset }) => dataset['id']!);
  await open();
  const named = launchesInView().find(({ spot }) => spot.name === barsName())!;
  expect(marked()).toEqual([named.spot.id]);
  await go('open:elfer');
  expect(marked()).toEqual([]);
  /* the launch that was open last, but for a new route the one at its start */
  const other = launchesInView().find(({ spot }) => spot.id !== 'elfer' && spot.id !== named.spot.id)!.spot;
  await go('close');
  const last = barsName();
  await go('route', `tap:${other.at.join()}`);
  expect([last, S.route.points.length, barsName()]).toEqual(['Elfer', 1, other.name]);
  /* it stays the one of the closed route, also if the pilot moves the map, until it is off the map */
  const [x, y] = other.at;
  await go(`tap:${x + 60},${y}`);
  leaveSections();
  await go('close');
  const ofRoute = barsName();
  const [nearX, nearY] = named.spot.at;
  Object.assign(S.map, { x: nearX, y: nearY, k: 8 });
  await settle();
  expect([ofRoute, barsName()]).toEqual([other.name, named.spot.name]);
  /* the button for the position moves it too */
  await go('open:elfer', 'close');
  S.me = { at: other.at, ms: Date.now() };
  await go('near');
  expect(barsName()).toBe(other.name);
  /* the map has returned from the launch of this route */
  await open('route', 'route-load:rofan', 'close');
  expect(barsName()).toBe(named.spot.name);
});
