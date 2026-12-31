/** The marks in the list of XC routes: the verdict that each route has once it is open. */
import { expect, it, vi } from 'vitest';
import { blank, LOADING, mapReading, ready, unserved, valueOf, type Airspace, type Feed, type Reading } from '@av/feed';
import { clamp } from '@av/air/math';
import { kmh, xy, type Pos } from '@av/pilot';
import { invalidate } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { xcOrigin } from '../src/route/commands.ts';
import { changed, DESKTOP, eachHour, find, findAll, go, open, PHONE, resize, saveData, settle, use } from './app.ts';
import { calm, calmWeek } from './weather.ts';

const rows = (): readonly HTMLElement[] => findAll('.xc-task:not([disabled])');
const markIn = (at: Element) => {
  const { verdict, soft } = at.querySelector<SVGElement>('.mark')!.dataset;
  return [verdict, soft];
};
const listed = () => rows().map(row => markIn(row)[0]);
/** Which rows still load. Their mark is a question mark, because a row without one looks like a good route. */
const loading = () => rows().map(row => row.getAttribute('aria-label')!.includes(', Loading'));
/** The arrival of every route in the list, ms. */
function arrivalsIn(source: Feed): readonly number[] {
  const { calls } = vi.mocked(source.xcRoutes).mock;
  const { routes, alternatives = [] } = valueOf(source.xcRoutes(...calls.at(-1)!))!;
  return [...routes, ...alternatives].map(({ arrivalMs }) => arrivalMs);
}

it('are those of the planner, also for the wind at the landing', async () => {
  resize(DESKTOP);
  const quiet = calmWeek();
  const source = changed({ xcRoutes: vi.fn(quiet.xcRoutes) }, quiet);
  use(source);
  await open('route', 'route-page:xc');
  expect(listed()).not.toContain('no');
  /* the wind comes up when half of the routes have landed */
  const arrivals = [...arrivalsIn(source)].sort((a, b) => a - b);
  const windy = arrivals[arrivals.length >> 1]!;
  use(eachHour(hour => calm(hour, hour.at >= windy ? { speed: 60 } : {})));
  await settle();
  const refused = listed().filter(verdict => verdict === 'no').length;
  expect([refused > 0, refused < listed().length]).toEqual([true, true]);
  const before = rows().map(row => [row.dataset['act']!, markIn(row), row.getAttribute('aria-label')!] as const);
  for (const [act, mark, label] of before) {
    await go(act);
    expect([act, markIn(find('.head'))]).toEqual([act, mark]);
    expect(label.includes(', No-go, ')).toBe(mark[0] === 'no');
  }
});

it('wait for all of the weather on the way', async () => {
  resize(DESKTOP);
  const source = calmWeek();
  const withRest = (rest: Reading<never> | null) =>
    changed({ along: (...how) => ready(valueOf(source.along(...how))!, rest) }, source);
  use(withRest(LOADING));
  await open('route', 'route-page:xc');
  expect([new Set(loading()), new Set(listed())]).toEqual([new Set([true]), new Set(['unknown'])]);
  use(changed({ airspace: () => LOADING }, source));
  await settle();
  expect(new Set(loading())).toEqual(new Set([true]));
  use(withRest(blank('failed')));
  await settle();
  expect(loading()).not.toContain(true);
});

it('load only the day of the route, and only for the rows in view', async () => {
  resize({ ...PHONE, h: 100 });
  const source = calmWeek();
  const along = vi.fn(source.along);
  use(changed({ along }, source));
  await open('route', 'route-page:xc');
  const waiting = loading();
  expect(waiting.indexOf(true)).toBeGreaterThan(0);
  expect(waiting.lastIndexOf(false)).toBeLessThan(waiting.indexOf(true));
  expect(new Set(along.mock.calls.map(([line]) => line.join(';'))).size).toBe(waiting.indexOf(true));
  expect(along.mock.calls.every(([, , , onlyDay]) => onlyDay)).toBe(true);
  along.mockClear();
  await go(rows()[0]!.dataset['act']!);
  expect(S.page).toBeNull();
  expect(along.mock.calls.some(([, , , onlyDay]) => !onlyDay)).toBe(true);
});

it('are unknown with a data saver, which loads nothing for them', async () => {
  resize(DESKTOP);
  const source = calmWeek();
  const along = vi.fn(source.along);
  use(changed({ along }, source));
  saveData();
  await open('route', 'route-page:xc');
  expect(new Set(listed())).toEqual(new Set(['unknown']));
  expect(along).not.toHaveBeenCalled();
  /* the weather of the open route is loaded anyway */
  await go(rows()[0]!.dataset['act']!);
  const [open1, ...others] = rows().map(markIn);
  expect([open1, find('.xc-task[aria-pressed=true]')]).toEqual([markIn(find('.head')), rows()[0]]);
  expect(open1![0]).not.toBe('unknown');
  expect(new Set(others.map(([verdict]) => verdict))).toEqual(new Set(['unknown']));
});

/** A feed that returns the same answers until a test changes one, as the live feed does. */
function steady() {
  const source = eachHour(hour => calm(hour, { speed: 20 }));
  const routes = new Map<string, ReturnType<Feed['along']>>();
  const reads = vi.fn();
  const now: Pick<Feed, 'relief' | 'airspace' | 'launches'> = {
    relief: (...how) => source.relief(...how),
    airspace: () => NO_ZONES,
    launches: view => source.launches(view)
  };
  const along: Feed['along'] = (points, ...how) => {
    const key = JSON.stringify([points, ...how]);
    const answer =
      routes.get(key) ??
      mapReading(source.along(points, ...how), air => ({
        at: (...where: Parameters<typeof air.at>) => {
          reads();
          return air.at(...where);
        }
      }));
    routes.set(key, answer);
    return answer;
  };
  use(
    changed(
      {
        along,
        relief: (...how) => now.relief(...how),
        airspace: (...how) => now.airspace(...how),
        launches: (...how) => now.launches(...how)
      },
      source
    )
  );
  return { source, now, reads };
}
/** Width of the box of a long route, units. */
const LONG = 300;
const NO_ZONES = ready<readonly Airspace[]>([]);

it('stay as they are while other data arrive, and follow the limits of the pilot', async () => {
  resize(DESKTOP);
  const { reads } = steady();
  await open('route', 'route-page:xc');
  const before = listed();
  expect(before).not.toContain('no');
  reads.mockClear();
  invalidate();
  await settle();
  expect([listed(), reads.mock.calls.length]).toEqual([before, 0]);
  saveData();
  invalidate();
  await settle();
  expect(listed()).toEqual(before);
  S.limits = { ...S.limits, wind: kmh(10) };
  await settle();
  expect(new Set(listed())).toEqual(new Set(['no']));
});

it.each(['ground', 'airspace', 'launch'] as const)('follow new data about the %s', async what => {
  resize(DESKTOP);
  const { source, now } = steady();
  await open('route', 'route-page:xc');
  expect(listed()).not.toContain('no');
  const [origin] = xcOrigin();
  const [x, y] = xy(origin!.lat, origin!.lon);
  const around = (half: number): Airspace['rings'][number] =>
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([right, up]) => [x + right! * half, y + up! * half]); // prettier-ignore
  const zones = ready<readonly Airspace[]>([
    {
      ...{ id: 'one', name: 'Stubai', kind: 'nogo', cls: 'P', hours: unserved('airspace-hours') },
      ...{ floor: { metres: 0, overGround: true }, ceiling: { metres: Infinity, overGround: false } },
      /* open over the launch, whose own verdict would change too */
      rings: [around(1e5), around(10)]
    }
  ]);
  const high = new Map<string, ReturnType<Feed['relief']>>();
  if (what === 'launch')
    now.launches = view => mapReading(source.launches(view), all => all.map(spot => ({ ...spot, closed: true })));
  else if (what === 'airspace') now.airspace = () => zones;
  else
    now.relief = (...how) => {
      const key = how.join('|');
      const own: ReturnType<Feed['relief']> =
        high.get(key) ??
        mapReading(source.relief(...how), low => ({ ...low, at: (...where) => (low.at(...where) ?? 0) + 2500 }));
      high.set(key, own);
      return own;
    };
  invalidate();
  await settle();
  expect(new Set(listed())).toEqual(new Set(['no']));
  const mark = markIn(rows()[0]!);
  await go(rows()[0]!.dataset['act']!);
  expect(markIn(find('.head'))).toEqual(mark);
});

it('judge the slope at the start on the ground of each route, as the planner does', async () => {
  resize(DESKTOP);
  await open('route');
  /* long routes have coarser ground, on which the slope at the same start can face another way */
  const { x: start } = S.map;
  const grounds = new Map<boolean, ReturnType<Feed['relief']>>(
    [-20, 20].map(rise => [rise > 0, ready({ at: (x: number) => 1500 + rise * clamp(x - start, -5, 5) })])
  );
  const relief: Feed['relief'] = ([w, , e]) => grounds.get(e - w > LONG)!;
  use(
    changed(
      { relief, launches: () => ready([]), airspace: () => NO_ZONES },
      eachHour(hour => calm(hour, { from: 90, speed: 14 }))
    )
  );
  await go('route-page:xc');
  const before = rows().map(row => [row.dataset['act']!, markIn(row)] as const);
  const isTailwind = rows().map(row => row.getAttribute('aria-label')!.includes('Tailwind'));
  expect(new Set(isTailwind).size).toBe(2);
  for (const [act, mark] of before) {
    await go(act);
    invalidate();
    await settle();
    expect([act, markIn(find('.head'))]).toEqual([act, mark]);
    expect(rows().map(markIn)).toEqual(before.map(([, one]) => one));
  }
});

it('keep the verdict of the launch while the start of the open route is dragged', async () => {
  resize(DESKTOP);
  const { source, now } = steady();
  now.launches = view => mapReading(source.launches(view), all => all.map(spot => ({ ...spot, closed: true })));
  await open('route', 'route-page:xc');
  await go(rows()[0]!.dataset['act']!);
  expect(new Set(listed())).toEqual(new Set(['no']));
  const { points } = S.route;
  const [[x, y], ...rest] = points as readonly [Pos, ...Pos[]];
  Object.assign(S.route, {
    isDragged: true,
    history: [{ points: points.map(at => [...at]), name: '' }],
    points: [[x + 5, y], ...rest]
  });
  await settle();
  expect(new Set(listed().slice(1))).toEqual(new Set(['no']));
});
