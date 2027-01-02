/** The wide layout: its buttons, a pane over the map, and the list of launches. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_DATA } from '@av/air';
import { act, barsName, beat, bestFirst, dayOf, isAnimating, S } from '@av/state/testing';
import { rows } from '../src/board/rows.ts';
import { inSight } from '../src/map/camera.ts';
import { launchesInView } from '../src/map/launches.ts';
import { mapStage } from '../src/map/stage.ts';
import { textNow } from '../src/share/text/index.ts';
import { pointer } from './hand.ts';
import {
  changed,
  DESKTOP,
  feed,
  find,
  findAll,
  go,
  has,
  namesOf,
  open,
  pass,
  press,
  resize,
  settle,
  tap,
  textsOf,
  use
} from './app.ts';

/** Height of the pane, px. A test has no layout, and this screen has no notch. */
let high = DESKTOP.h;
beforeEach(async () => {
  high = DESKTOP.h;
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.className === 'safe-top' ? 0 : high;
  });
  resize(DESKTOP);
  await open();
});

describe('a pane', () => {
  it('has the focus, also a picker', async () => {
    for (const [key, where] of [
      ['g', '.wide-side'],
      ['l', '.wide-layers']
    ] as const) {
      await open();
      (document.activeElement as HTMLElement | null)?.blur();
      await press(key);
      expect(document.activeElement!.closest(where), key).not.toBeNull();
    }
  });
  it('is left with the button that opened it, and no button moves', async () => {
    await go('open:elfer');
    const tools = (): readonly (string | null)[] => namesOf('.wide-tools > :first-child button').slice(-5);
    const inPlace = tools();
    expect(inPlace).toEqual(['Current location', 'Glide range', 'Route planner', '3D view', 'Layers']);
    for (const name of inPlace.slice(1)) {
      const button = `.wide-tools [aria-label="${name}"]`;
      await tap(button);
      expect([has(`${button}[aria-pressed=true]`), tools()]).toEqual([true, inPlace]);
      await tap(button);
      expect([has(`${button}[aria-pressed=true]`), S.pane]).toEqual([false, 'launch']);
    }
  });
  it('stays in use beside the layer picker, with its pages, its changes and its picture to share', async () => {
    await go('open:elfer', 'layers');
    await tap('.wide-side [data-act="page:sounding"]');
    await go('span:3');
    expect([S.isPicking, textsOf('.wide-side [aria-selected=true]')]).toEqual([true, ['Sounding']]);
    await go('layers');
    expect([S.page, S.span]).toEqual(['sounding', 3]);
    await go('layers');
    await tap('.wide-side [aria-label="All charts"]');
    expect([S.isPicking, has('.wide[data-big]')]).toEqual([false, true]);
    await open('route', 'route-load:stubai');
    const text = await textNow();
    await go('layers');
    expect((await textNow())!).toBe(text);
    await go('show:pickup');
    expect(textsOf('.pickup .button')).not.toContain('Choose a landing');
  });
  it('opens with the first click on the map, also from the layer picker', async () => {
    await go('layers');
    const map = find('[data-map]');
    pointer(map, 'pointerdown', 900, 400, { pointerType: 'mouse' });
    pointer(map, 'pointerup', 900, 400, { pointerType: 'mouse' });
    await pass(400);
    expect([S.pane, S.isPicking]).toEqual(['launch', false]);
  });
  it('with all charts covers the map as long as it is on top, and has its buttons in place', async () => {
    await go('open:elfer');
    const isWhole = (): boolean => has('.wide[data-big]');
    const buttons = (): readonly (string | null)[] => namesOf('.wide-side .head button');
    /* the buttons of the map start a route, until the charts cover them */
    expect(buttons()).toEqual(['Save', 'Share', 'All charts', 'Close']);
    await tap('.wide-side [aria-label="All charts"]');
    expect([isWhole(), buttons()]).toEqual([true, ['Save', 'Route', 'Share', 'Back to the map', 'Close']]);
    await press('g');
    expect([isWhole(), S.pane]).toEqual([false, 'glide']);
    await press('Escape');
    expect([isWhole(), S.pane]).toEqual([true, 'launch']);
    await press('Escape');
    expect([isWhole(), S.pane]).toEqual([false, 'launch']);
    await press('Escape');
    expect(S.pane).toBeNull();
  });
  it('slides over the map, which only moves for a place behind it or behind the list', async () => {
    const fromWest = launchesInView()
      .map(({ spot }) => spot)
      .toSorted((a, b) => a.at[0] - b.at[0]);
    const { x } = S.map;
    const moves = [];
    for (const spot of [fromWest[2]!, fromWest.at(-2)!]) {
      await open();
      await go(`open:${spot.id}`);
      expect(inSight(spot.at), spot.name).toBe(true);
      moves.push(S.map.x !== x);
      await go('close');
      expect(S.map.x, spot.name).toBeCloseTo(x, 6);
    }
    expect(moves).toEqual([false, true]);
    const hours = barsName();
    await go('board');
    expect([S.map.x, barsName()]).toEqual([x, hours]);
    await go(`open:${fromWest[2]!.id}`);
    expect([S.map.x < x, inSight(fromWest[2]!.at)]).toEqual([true, true]);
  });
});

it('opens a launch on another day from the list, and the route below it keeps its start', async () => {
  await open('board', 'route', 'route-load:stubai');
  S.t = 11.25;
  await go('list:view', find('.wide-list [data-act^="cell:"][data-act$=",2"]').dataset['act']!);
  expect([S.pane, dayOf(S.t)]).toEqual(['launch', 2]);
  await go('leave');
  expect([S.pane, S.t]).toEqual(['route', 11.25]);
});
describe('the charts of a launch', () => {
  it('slide to another day, also before one of their tabs was selected', async () => {
    await go('open:elfer');
    S.hasNoMotion = false;
    act('day-by:1');
    await pass(50);
    expect([S.page, isAnimating('spin')]).toEqual([null, true]);
    await pass(1000);
  });
  it('have one height under the finger', async () => {
    /* the sounding is beside the windgram */
    resize({ w: 1800, h: 1000 });
    await open('open:elfer', 'step', 'step');
    const heights = (): readonly (string | null)[] => findAll('.cursor').map(ring => ring.getAttribute('cy'));
    S.probe = 3000;
    beat();
    await pass(50);
    expect([heights().length, new Set(heights()).size]).toEqual([2, 1]);
  });
});

it('has the launches below a low pane on the map', async () => {
  const onMap = (): number => launchesInView().length;
  const all = onMap();
  await go('route');
  const beside = onMap();
  high = 58;
  await settle();
  expect([beside < all, onMap() > beside]).toEqual([true, true]);
});

describe('the list', () => {
  const names = (): readonly string[] => textsOf('.wide-list .board-week > button > b');
  it('is closed at first, and loads nothing until it opens', async () => {
    const [week, launchWeek] = [vi.fn(feed.week), vi.fn(feed.launchWeek)];
    use(changed({ week, launchWeek }));
    await settle();
    /* the launch at the centre has the hours of the time bar */
    const places = (): number => new Set([...week.mock.calls, ...launchWeek.mock.calls].map(([{ lat }]) => lat)).size;
    expect([has('.wide-list'), S.pane, places()]).toEqual([false, null, 1]);
    await go('board');
    expect([has('.wide-list'), S.pane, places() > 8]).toEqual([true, null, true]);
    /* Telfs is under the list */
    expect(['Telfs', 'Seegrube'].map(name => names().includes(name))).toEqual([false, true]);
    await go('board');
    expect(has('.wide-list')).toBe(false);
  });
  it('goes with the map to the own position', async () => {
    await go('board');
    const inView = (): readonly string[] => launchesInView().map(({ spot }) => spot.name);
    const before = inView();
    const east = Math.max(...launchesInView().map(({ spot }) => spot.at[0]));
    S.me = { at: [east, S.map.y], ms: Date.now() };
    await go('near');
    await pass(300);
    expect(inView()).not.toEqual(before);
    expect(names().filter(name => !inView().includes(name))).toEqual([]);
  });
  it('keeps the focus on the open day when it changes, also when the week starts a day earlier or later', async () => {
    await go('board');
    const cell = find<HTMLElement>('.wide-list .seven button[aria-pressed=true]');
    const spot = cell.dataset['act']!.split(',')[0];
    cell.focus();
    /** The open day of the row in focus, and its first day. */
    const focus = (): readonly (string | null | undefined)[] => {
      const at = document.activeElement!;
      const isOpen = at.matches('.seven > [aria-pressed=true]');
      return [
        isOpen ? at.getAttribute('data-act') : null,
        at.parentElement?.firstElementChild?.getAttribute('data-act')
      ];
    };
    await press('PageDown');
    expect(focus()).toEqual([`${spot},1`, `${spot},0`]);
    /* yesterday is open, so the week starts with it; then today again */
    await go('day:-1');
    expect(focus()).toEqual([`${spot},-1`, `${spot},-1`]);
    await press('PageDown');
    expect(focus()).toEqual([`${spot},0`, `${spot},0`]);
    /* a tap on a day of the week of yesterday */
    await go('day:-1');
    find<HTMLElement>(`[data-act="${spot},3"]`).focus();
    await tap(`[data-act="${spot},3"]`);
    expect(focus()).toEqual([`${spot},3`, `${spot},0`]);
  });
  it('keeps the focus on its button, which moves with it', async () => {
    find('[data-act="board"]').focus();
    for (const where of ['.wide-list', '.corner']) {
      await go('board');
      expect(document.activeElement).toBe(find(`${where} [data-act="board"]`));
    }
  });
  it('is where the pane was if the window gets wide', async () => {
    resize({ w: 800, h: DESKTOP.h });
    await open('board', 'open:elfer');
    resize(DESKTOP);
    await settle();
    expect([has('.wide-list'), S.pane, S.site?.name]).toEqual([true, 'launch', 'Elfer']);
    await go('back');
    expect(S.pane).toBeNull();
  });
  it('has the week of every launch', async () => {
    await go('board');
    const days = namesOf('.wide-list .seven button');
    expect(days.length).toBeGreaterThan(50);
    expect(days.filter(day => day!.endsWith(NO_DATA))).toEqual([]);
  });
  it('has the hours of the marks, without a request of its own', async () => {
    const [launchHours, hoursAt] = [vi.fn(feed.launchHours), vi.fn(feed.hoursAt)];
    use(changed({ launchHours, hoursAt }));
    await settle();
    const boxes = (): number => new Set(launchHours.mock.calls.map(([box]) => box.join())).size;
    const before = boxes();
    await go('board', 'later:1');
    expect([names().length > 10, before, boxes(), hoursAt.mock.calls.length]).toEqual([true, 1, 1, 0]);
  });
  it('has the best one first, also if it opens beside another launch', async () => {
    await go('open:elfer', 'day:1', 'board');
    const { shown } = rows(false);
    expect(shown.map(({ spot }) => spot.name)).toEqual(shown.toSorted(bestFirst).map(({ spot }) => spot.name));
  });
  it('keeps its order after a click on another day of a launch, and has a new one for another hour', async () => {
    await go('board');
    const all = names();
    await go(findAll('.wide-list .seven')[2]!.children[1]!.getAttribute('data-act')!);
    expect([dayOf(S.t), S.site?.name, names()]).toEqual([1, all[2], all]);
    await go('later:1');
    expect([S.pane, names().toSorted()]).toEqual(['launch', all.toSorted()]);
    expect(names()).not.toEqual(all);
  });
  it('keeps its rows when the app moves the map, and while the pilot does', async () => {
    await go('board', 'open:elfer');
    const all = names().toSorted();
    await go('glide');
    expect([S.map.k > 2, names().toSorted()]).toEqual([true, all]);
    mapStage()!.drag(120, 0);
    await go('later:1');
    expect(names().toSorted()).toEqual(all);
    await pass(300);
    expect(names().length).toBeLessThan(all.length);
  });
});
