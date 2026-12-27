/** Lists of launches, of saved routes and of search results: their order, and which forecasts they load. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blank, ready, unserved, type Feed, type Found } from '@av/feed';
import { bareSpot, xy, type Spot } from '@av/pilot';
import { NO_DATA, type Hour } from '@av/sky';
import { noon } from '../../../packages/pilot/test/noon.ts';
import { rows } from '../src/board/rows.ts';
import { S } from '../src/core/state.ts';
import { mapStage } from '../src/map/MapView.tsx';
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
  resize,
  settle,
  textOf,
  textsOf,
  use,
  withHours
} from './app.ts';

let elfer: Spot;
beforeEach(async () => {
  await open('open:elfer');
  elfer = S.site!;
  await open();
});
/** Launches side by side, too far from any listed one to be the same. */
const copies = (count: number): readonly Spot[] =>
  Array.from({ length: count }, (_, i) => {
    const lat = elfer.lat + 0.0005 + i * 0.001;
    return { ...elfer, id: `copy-${i}`, name: `Copy ${i}`, lat, at: xy(lat, elfer.lon) };
  });
async function scrollTo(list: HTMLElement, top: number): Promise<void> {
  list.scrollTop = top;
  list.dispatchEvent(new Event('scroll'));
  await settle();
}

describe('the launches', () => {
  const PEAK = 14;
  /** Another climb rate for the first copy than for the others. */
  const climbing = (
    climbs: (t: number) => readonly [first: number, others: number],
    change: Partial<Hour> = {}
  ): Feed =>
    withHours((hour, { t, at }) => {
      const isFirst = at[1] === copies(1)[0]!.at[1];
      const climb = climbs(t)[isFirst ? 0 : 1];
      const { lift } = noon();
      return hour && { ...noon({ lift: { ...lift, climb } }), ...(isFirst && change), at: hour.at, hour: hour.hour };
    });
  const order = (): readonly string[] => rows(true).shown.map(({ spot }) => spot.id);
  it('are listed by the peak of the day, and stay in place while the hour changes or days are dragged', async () => {
    /* at the peak of the first day the last one is better, on the next day the first one, at other hours the other way round */
    use(climbing(t => (t >= 24 === (t % 24 === PEAK) ? [3, 1] : [1, 3])));
    S.saved = copies(2);
    await go('board', 'list:saved');
    const first = ['copy-1', 'copy-0'];
    expect(order()).toEqual(first);
    await go('later:2');
    expect(order()).toEqual(first);
    Object.assign(S, { t: S.t + 24, scrub: true });
    await settle();
    expect(order()).toEqual(first);
    S.scrub = false;
    await settle();
    expect(order()).toEqual(first.toReversed());
  });
  it('with a warning are below those without, whatever their climb rate', async () => {
    use(climbing(() => [3, 1], { rain: 1 }));
    S.saved = copies(2);
    await go('board', 'list:saved');
    expect(order()).toEqual(['copy-1', 'copy-0']);
  });
  it('load their forecast when their row is scrolled into view', async () => {
    const week = vi.fn(feed.week);
    use(changed({ week }));
    S.saved = copies(40);
    await go('board', 'list:saved');
    const loaded = (): number => {
      const places = new Set(week.mock.calls.map(([{ lat }]) => lat));
      return S.saved.filter(({ lat }) => places.has(lat)).length;
    };
    const first = loaded();
    expect([findAll('.board-row').length, first > 10, first < 25]).toEqual([40, true, true]);
    await scrollTo(find('.board-list'), 520);
    expect(loaded()).toBe(first + 10);
  });
  it('have a forecast on days without map data', async () => {
    use(changed({ hoursAt: () => unserved('map-days'), launchWeeks: () => unserved('launch-weeks') }));
    await go('list:view', 'board', 'day:4');
    expect(findAll('.board-row').length).toBeGreaterThan(8);
    expect(has('.board-row .mark[data-verdict=unknown]')).toBe(false);
  });
  it('on the map are as many as fit, with the number of the others', async () => {
    use(changed({ launches: () => ready(copies(30)) }));
    await go('board', 'list:view');
    expect([findAll('.board-row').length, textsOf('.board-more')]).toEqual([24, [expect.stringMatching(/^\+6 /)]]);
  });
});

describe('the list of the wide layout', () => {
  beforeEach(async () => {
    resize(DESKTOP);
    await open();
  });
  it('is closed at first, and loads nothing until it opens', async () => {
    const week = vi.fn(feed.week);
    use(changed({ week, launchWeeks: () => unserved('launch-weeks') }));
    await settle();
    /* the launch at the centre has the hours of the time bar */
    const places = (): number => new Set(week.mock.calls.map(([{ lat }]) => lat)).size;
    expect([has('.wide-list'), S.pane, places()]).toEqual([false, null, 1]);
    await go('board');
    expect([has('.wide-list'), S.pane, places() > 8]).toEqual([true, null, true]);
    /* Telfs is under the list */
    const names = textsOf('.wide-list .board-week > button > b');
    expect(['Telfs', 'Seegrube'].map(name => names.includes(name))).toEqual([false, true]);
    await go('board');
    expect(has('.wide-list')).toBe(false);
  });
  it('is where the pane was if the window gets wide', async () => {
    resize({ w: 800, h: DESKTOP.h });
    await open('board', 'open:elfer');
    resize(DESKTOP);
    await settle();
    expect([has('.wide-list'), S.pane, S.site?.id]).toEqual([true, 'launch', elfer.id]);
    await go('back');
    expect(S.pane).toBeNull();
  });
  it('has the week of every launch, also if the server has no file for all of them', async () => {
    use(changed({ launchWeeks: () => unserved('launch-weeks') }));
    await go('board');
    const days = namesOf('.wide-list .seven button');
    expect(days.length).toBeGreaterThan(50);
    expect(days.filter(day => day!.endsWith(NO_DATA))).toEqual([]);
  });
  it('keeps its rows when the app moves the map, until the pilot does', async () => {
    const names = (): readonly string[] => textsOf('.wide-list .board-week > button > b').toSorted();
    await go('board', 'open:elfer');
    const all = names();
    await go('glide');
    expect([S.map.k > 2, names()]).toEqual([true, all]);
    mapStage()!.drag(120, 0);
    await pass(600);
    await settle();
    expect(names().length).toBeLessThan(all.length);
  });
  it('keeps its rows while the map moves', async () => {
    await go('board');
    const stage = mapStage()!;
    const rowsWith = async (view: Partial<typeof S.map>, busy: boolean): Promise<readonly string[]> => {
      Object.assign(S.map, view);
      stage.busy = busy;
      await settle();
      await settle();
      return textsOf('.wide-list .board-week > button');
    };
    const before = await rowsWith({ k: 2.5 }, false);
    await rowsWith({}, true);
    const x = S.map.x - 200;
    expect(await rowsWith({ x }, true)).toEqual(before);
    expect(await rowsWith({ x }, false)).not.toEqual(before);
  });
});

it('checks saved routes from map data when their rows are in view', async () => {
  const along = vi.fn(feed.along);
  use(changed({ along }));
  const [{ points }] = S.routes as readonly [(typeof S.routes)[number]];
  S.routes = Array.from({ length: 30 }, (_, i) => ({
    id: `r${i}`,
    name: `Route ${i}`,
    points: points.map(([x, y]) => [x + i, y] as const)
  }));
  await go('route', 'route-page:saved');
  const marks = (query = ''): number => findAll(`.route-row .mark${query}`).length;
  const waiting = marks('[data-verdict=wait]');
  expect([marks(), waiting > 0, waiting < 20]).toEqual([30, true, true]);
  /* the weather between the points that are read is not known */
  expect(marks('[data-soft]:not([data-verdict=wait])') + marks('[data-verdict=no]')).toBe(30 - waiting);
  await scrollTo(find('.rows'), 1800);
  expect([marks('[data-verdict=wait]'), along.mock.calls]).toEqual([0, []]);
});

describe('the search', () => {
  const names = (): readonly string[] => textsOf('.page .line > b');
  const NEARBY: Found = { kind: 'launch', name: 'Nearby', area: '', place: { lat: 47.12, lon: 11.32 } };
  it('has distances only from the position of the pilot', async () => {
    const results: readonly Found[] = [{ kind: 'town', name: 'Neustift', area: '', place: { lat: 47.11, lon: 11.31 } }];
    use(changed({ find: () => ready(results) }));
    const away = async (me: typeof S.me): Promise<string | undefined> => {
      S.me = me;
      await settle();
      return textOf('.page .line > span');
    };
    await go('show:search');
    expect([await away(null), await away({ at: elfer.at, ms: Date.now() })]).toEqual([
      '',
      expect.stringMatching(/km$/)
    ]);
  });
  it('assesses only launches nearby', async () => {
    const hoursAt = vi.fn(feed.hoursAt);
    const results: readonly Found[] = [
      { kind: 'launch', name: elfer.name, area: '', place: elfer },
      { kind: 'launch', name: 'Far away', area: '', place: { lat: 45, lon: 6 } },
      { kind: 'town', name: 'Neustift', area: '', place: { lat: 47.11, lon: 11.31 } }
    ];
    use(changed({ hoursAt, find: () => ready(results) }));
    await go('show:search');
    const asked = new Set(hoursAt.mock.calls.flatMap(([own]) => own.map(({ lat }) => lat)));
    expect(results.map(({ place }) => asked.has(place.lat))).toEqual([true, false, false]);
    expect(findAll('.page .line').map(line => line.querySelector('.mark') !== null)).toEqual([true, false, false]);
  });
  it('has the saved places before the launches around, each once, also without a signal', async () => {
    S.saved = [bareSpot({ id: 'mine', name: 'My meadow', area: '', lat: 48.3, lon: 11.5, kind: 'pin' }), elfer];
    const around: readonly Found[] = [NEARBY, { kind: 'launch', name: elfer.name, area: '', place: elfer }];
    use(changed({ find: query => ready(query ? [NEARBY] : around) }));
    await go('show:search');
    const saved = [elfer.name + elfer.area, 'My meadow'];
    expect(names()).toEqual([...saved, 'Nearby']);
    await go('search:near');
    expect(names()).toEqual(['Nearby']);
    use(changed({ find: () => blank('offline') }));
    await go('search:');
    expect([names(), has('.page [data-act=retry]')]).toEqual([saved, true]);
    await go('go-first');
    expect([S.site?.id, S.full]).toEqual([elfer.id, null]);
  });
});
