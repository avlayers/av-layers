/** Lists of launches, of saved routes and of search results: their order, and which forecasts they load. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blank, LOADING, ready, unserved, type Feed, type Found } from '@av/feed';
import { bareSpot, IMPERIAL, xy, type Spot } from '@av/pilot';
import type { Hour } from '@av/air';
import { HOUR_MS } from '@av/air/math';
import { act, S } from '@av/state/testing';
import { noon } from '../../../packages/pilot/test/noon.ts';
import { rows } from '../src/board/rows.ts';
import {
  changed,
  feed,
  find,
  findAll,
  go,
  has,
  nameOf,
  NOON,
  open,
  settle,
  tap,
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
  it('are listed by the open hour, and stay in place while hours are dragged or load', async () => {
    let isLoading = false;
    const best = climbing(t => (t > NOON ? [3, 1] : [1, 3]));
    use(changed({ hoursAt: (...how) => (isLoading ? LOADING : best.hoursAt(...how)) }, best));
    S.saved = copies(2);
    await go('board', 'list:saved');
    const first = ['copy-1', 'copy-0'];
    expect(order()).toEqual(first);
    Object.assign(S, { t: S.t + 2, scrub: true });
    await settle();
    expect(order()).toEqual(first);
    isLoading = true;
    S.scrub = false;
    await settle();
    expect(order()).toEqual(first);
    isLoading = false;
    await settle();
    expect(order()).toEqual(first.toReversed());
  });
  it('are in their own order until the last one has its hour', async () => {
    const best = climbing(() => [1, 3]);
    let loaded = 1;
    const some: Feed['hoursAt'] = (places, ...how) => (places.length > loaded ? LOADING : best.hoursAt(places, ...how));
    use(changed({ hoursAt: some, week: (place, ...how) => (loaded < 2 ? LOADING : best.week(place, ...how)) }, best));
    S.saved = copies(2);
    await go('board', 'list:saved');
    expect(order()).toEqual(['copy-0', 'copy-1']);
    loaded = 2;
    await settle();
    expect(order()).toEqual(['copy-1', 'copy-0']);
  });
  it('have no hills until their whole day is there', async () => {
    const hills = (): number => findAll('.board-row .hill').length;
    S.saved = [elfer];
    /* the map has the open hour of the launch */
    use(changed({ week: () => LOADING }));
    await go('board', 'list:saved');
    const before = [find('.board-row .mark').dataset['verdict'], hills()];
    use(feed);
    await settle();
    expect([before, hills() > 0]).toEqual([['ok', 0], true]);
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
  it('are scrolled as they were when one of them closes, and a new list starts at its top', async () => {
    S.saved = copies(40);
    await go('board', 'list:saved');
    await scrollTo(find('.board-list'), 520);
    await tap('.board-row:nth-child(12)');
    expect(S.pane).toBe('launch');
    await go('leave');
    expect(find('.board-list').scrollTop).toBe(520);
    await go('leave', 'board');
    expect(find('.board-list').scrollTop).toBe(0);
  });
  it('on the map are those of before while the map returns from one of them', async () => {
    const inView = (): readonly string[] => rows(false).shown.map(({ spot }) => spot.id);
    await go('list:view', 'board');
    const before = inView();
    await go(`here:${xy(47.9651, 11.7713).join()}`);
    act('leave');
    expect(inView()).toEqual(before);
  });
  it('have a forecast on days without map data', async () => {
    use(changed({ hoursAt: () => unserved('map-days') }));
    await go('list:view', 'board', 'day:4');
    expect(findAll('.board-row').length).toBeGreaterThan(8);
    expect(has('.board-row .mark[data-verdict=unknown]')).toBe(false);
  });
  it('say the lift that they show, and none without it', async () => {
    const still = (at: readonly number[]): boolean => at[1] === elfer.at[1];
    use(withHours((hour, { at }) => hour && (still(at) ? { ...hour, lift: { ...hour.lift, climb: 0 } } : hour)));
    await go('board');
    const said = findAll('.board-row').map(row => [
      !!row.querySelector('.climb-tag'),
      /, climbs [\d.]+ m\/s$/.test(row.getAttribute('aria-label')!)
    ]);
    expect(said.filter(([shows, says]) => shows !== says)).toEqual([]);
    expect(new Set(said.map(([shows]) => shows))).toEqual(new Set([true, false]));
  });
  it('say the lift from the launch in AGL, and in feet', async () => {
    await go('above', 'board');
    expect(nameOf('.board-row')).toMatch(/, top of lift \+\d+ m AGL, climbs [\d.]+ m\/s$/);
    const metric = S.units;
    S.units = IMPERIAL;
    await go('above');
    expect(nameOf('.board-row')).toMatch(/, top of lift \d+ ft MSL, climbs \d+ ft\/min$/);
    S.units = metric;
  });
  it('on the map are as many as fit, with the number of the others', async () => {
    use(changed({ launches: () => ready(copies(30)) }));
    await go('board', 'list:view');
    expect([findAll('.board-row').length, textsOf('.board-more')]).toEqual([24, [expect.stringMatching(/^\+6 /)]]);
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
  expect(has('.route-row button[aria-label$="Loading"] .mark[data-verdict=wait]')).toBe(true);
  expect([marks(), waiting > 0, waiting < 20]).toEqual([30, true, true]);
  /* the weather between the points that are read is not known */
  expect(marks('[data-soft]:not([data-verdict=wait])') + marks('[data-verdict=no]')).toBe(30 - waiting);
  await scrollTo(find('.rows'), 1800);
  expect([marks('[data-verdict=wait]'), along.mock.calls]).toEqual([0, []]);
});

describe('the search', () => {
  const names = (): readonly string[] => textsOf('.page .line > b');
  const NEARBY: Found = { kind: 'launch', name: 'Nearby', area: '', place: { lat: 47.12, lon: 11.32 } };
  it.each([-1, 1])('ranks saved pins across the date line from side %i', async side => {
    const pin = (name: string, lon: number) => bareSpot({ id: name, name, area: '', kind: 'pin', lat: 0, lon });
    S.me = { at: xy(0, side * 179.99), ms: Date.now() };
    S.saved = [pin('Further', side * 179), pin('Nearest', -side * 179.99)];
    await go('show:search');
    expect(names().slice(0, 2)).toEqual(['Nearest', 'Further']);
    expect(textOf('.page .line > span')).toMatch(/^2.*km$/);
  });
  it('has distances only from the position of the pilot', async () => {
    const results: readonly Found[] = [{ kind: 'town', name: 'Neustift', area: '', place: { lat: 47.11, lon: 11.31 } }];
    use(changed({ find: () => ready(results) }));
    const away = async (me: typeof S.me): Promise<string | undefined> => {
      S.me = me;
      await settle();
      return textOf('.page .line > span');
    };
    await go('show:search');
    const [now, earlier] = [Date.now(), Date.now() - 3 * HOUR_MS];
    expect([
      await away(null),
      await away({ at: elfer.at, ms: now }),
      await away({ at: elfer.at, ms: earlier })
    ]).toEqual(['', expect.stringMatching(/km$/), '']);
  });
  it('shows that it is loading', async () => {
    use(changed({ find: () => LOADING }));
    await go('show:search', 'search:Seeg');
    expect(has('.page .loading')).toBe(true);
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
    expect(find('.page .line .mark').getAttribute('aria-label')).toBeTruthy();
    expect(findAll('.page .line').map(line => line.querySelector('.mark') !== null)).toEqual([true, false, false]);
  });
  it('has the saved places before the launches around, each once, also without a signal', async () => {
    S.saved = [bareSpot({ id: 'mine', name: 'My meadow', area: '', lat: 48.3, lon: 11.5, kind: 'pin' }), elfer];
    const around: readonly Found[] = [NEARBY, { kind: 'launch', name: elfer.name, area: '', place: elfer }];
    use(changed({ find: query => ready(query ? [NEARBY] : around) }));
    await go('show:search');
    const saved = [elfer.name + elfer.area, 'My meadow'];
    expect(names()).toEqual([...saved, 'Nearby']);
    /* the nearest first: from the pilot, or from the middle of the map if the position is old */
    for (const [age, first] of [
      [0, 'My meadow'],
      [3, saved[0]]
    ] as const) {
      S.me = { at: xy(48.3, 11.5), ms: Date.now() - age * HOUR_MS };
      await settle();
      expect(names()[0], String(age)).toBe(first);
    }
    S.me = null;
    await go('search:near');
    expect(names()).toEqual(['Nearby']);
    use(changed({ find: () => blank('offline') }));
    await go('search:');
    expect([names(), has('.page [data-act=retry]')]).toEqual([saved, true]);
    await go('go-first');
    expect([S.site?.id, S.full]).toEqual([elfer.id, null]);
  });
});
it('marks the row of the launch that was open last, and keeps the order when it closes', async () => {
  await go('list:view', 'board');
  const names = (): readonly (string | null)[] => textsOf('.board-row b');
  const before = names();
  await tap('.board-row:nth-child(3)');
  await go('leave');
  expect([names(), findAll('.board-row[data-open]').length]).toEqual([before, 1]);
  expect(find('.board-row[data-open]')).toBe(find('.board-row:nth-child(3)'));
});
