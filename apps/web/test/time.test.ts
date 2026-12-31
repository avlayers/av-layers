/** The time bar: what it shows of an hour and of a day, its days in other seasons and time zones, and the trend since the last run. */
import { describe, expect, it, vi } from 'vitest';
import { blank, clockAt, LOADING, ready, valueOf, type Feed } from '@av/feed';
import { isInBox, type Spot } from '@av/pilot';
import { createSampleFeed } from '@av/sample';
import { icons, type IconName } from '@av/tokens/icons';
import { noon } from '../../../packages/pilot/test/noon.ts';
import { barsFor } from '../src/board/rows.ts';
import { assess } from '../src/core/assessment.ts';
import type { Bar, Bars } from '../src/core/bar.ts';
import { barsName, dayBars, launchBars, modelBars } from '../src/core/bars.ts';
import { clockNow, dayLabel, msOf, tick } from '../src/core/clock.ts';
import { drawNow, render } from '../src/core/frames.ts';
import { writeLink } from '../src/core/link/index.ts';
import { act } from '../src/core/run.ts';
import { S } from '../src/core/state.ts';
import { dayHours, firstHour, lastHour } from '../src/core/time.ts';
import { endScrub, scrubTo, startScrub } from '../src/core/clockwork.ts';
import { trendOf } from '../src/core/trend.ts';
import { here } from '../src/layers/here.ts';
import { airOfDay } from '../src/paint/place.ts';
import {
  assets,
  barNow,
  barsNow,
  changed,
  DESKTOP,
  feed,
  find,
  findAll,
  go,
  has,
  nameOf,
  NOON,
  open,
  pass,
  PHONE,
  resize,
  saveData,
  settle,
  textOf,
  textsOf,
  use,
  withHours
} from './app.ts';
import { finger } from './hand.ts';

const CALM = noon({ speed: 3 });
/** Calm hours with this rain, mm/h, in the newest run and in the one before. Null is an hour without a forecast. */
const rain = (inRun: (t: number, isBefore: boolean) => number | null): Feed =>
  withHours((hour, { t, choice: { before = 0 } }) => {
    const fallen = inRun(t, before > 0);
    return hour && fallen !== null ? { ...CALM, at: hour.at, hour: hour.hour, rain: fallen } : null;
  });

it('has the forecast of the centre of the map if there is no launch', async () => {
  use(changed({ launches: () => ready([]) }));
  await open();
  expect(valueOf(dayBars(0))!.some(({ verdict }) => verdict !== 'unknown')).toBe(true);
  expect(has('[data-kind=centre]')).toBe(true);
});
it('has the same launch when a pane covers it', async () => {
  await open('open:elfer');
  const elfer = S.site!;
  use(changed({ launches: box => ready(isInBox(box, elfer.at) ? [elfer] : []) }));
  await open();
  const [x, y] = elfer.at;
  Object.assign(S.map, { x, y: y - 300 / S.map.k });
  await settle();
  const before = barsName();
  await go('board');
  expect([before, barsName()]).toEqual(['Elfer', 'Elfer']);
});
it('has the place of the pictures of the layers, and of the strips of the models', async () => {
  await open('open:bergeralm', 'layers');
  expect([here()!.spot.name, valueOf(modelBars(0, { model: null }))]).toEqual(['Bergeralm', barsNow()]);
  /* its hours stay as long as it is on the map */
  await go('close');
  expect([here()!.spot.name, barsName()]).toEqual(['Bergeralm', 'Bergeralm']);
  S.map.x += 2000;
  await settle();
  expect(here()!.spot.name).toBe(barsName());
  expect(barsName()).not.toBe('Bergeralm');
});
it.each([
  ['.pages', PHONE],
  ['.weekline', DESKTOP]
])('has the sign for why it has no hours, also once that changes: %s', async (bar, screen) => {
  const shows = (icon: IconName): boolean => find(bar).innerHTML.includes(/d="[^"]+"/.exec(icons[icon])![0]);
  const signs = async (why: 'outside' | 'offline'): Promise<readonly boolean[]> => {
    use(changed({ week: () => blank(why) }));
    await settle();
    return [shows('help'), shows('nosignal')];
  };
  resize(screen);
  await open('open:elfer');
  expect([await signs('outside'), await signs('offline')]).toEqual([
    [true, false],
    [false, true]
  ]);
});
it('keeps the weekline strip DOM across beat and scrub ticks while updating the marker overlay', async () => {
  resize(DESKTOP);
  await open('open:elfer');
  S.still = false;
  const strip = find('.weekline-days > svg.strip');
  const firstChild = strip.firstChild;
  const marksBefore = find('.weekline-days > svg.wing-over').innerHTML;
  startScrub();
  scrubTo(0, 13.4);
  await pass(300);
  expect(find('.weekline-days > svg.strip').firstChild).toBe(firstChild);
  expect(find('.weekline-days > svg.wing-over').innerHTML).not.toBe(marksBefore);
  /* a full draw with identical bars still hits the structural cache */
  render();
  drawNow();
  expect(find('.weekline-days > svg.strip').firstChild).toBe(firstChild);
  /* switching the open day invalidates and redraws the strip */
  scrubTo(1, 13);
  endScrub();
  await pass(300);
  expect(find('.weekline-days > svg.strip').firstChild).not.toBe(firstChild);
});
it('has the hours of the chosen model in every pane', async () => {
  use(withHours((hour, { choice }) => hour && { ...CALM, at: hour.at, hour: hour.hour, rain: choice.model ? 6 : 0 }));
  for (const pane of ['close', 'open:elfer', 'glide', 'zone:', 'route-load:stubai']) {
    await open('open:elfer', pane);
    const { verdict } = barNow();
    expect(verdict, pane).not.toBe('no');
    for (const model of ['gfs', null]) {
      S.model = model;
      await settle();
      expect(barNow().verdict, pane).toBe(model ? 'no' : verdict);
    }
  }
});
it('names the hours of a day in limits, and what they lack', async () => {
  use(rain(t => (t < 24 && (t < 10 || t > 13) ? 6 : 0)));
  await open('open:elfer', 'glide');
  expect(nameOf('.days [role=tab]')).toMatch(/^Thursday 13: .* 10–13/);
});
it('has the seven days from the open one if that is over', async () => {
  await open('open:elfer');
  for (const day of [0, -1]) {
    S.t = NOON + day * 24;
    await settle();
    const days = findAll('.days [role=tab]').map(({ dataset }) => dataset['keyAct']);
    expect(days).toEqual(Array.from({ length: 7 }, (_, i) => `day:${day + i}`));
  }
});

it('keeps the hills while those of a route are calculated, and has no verdict until then', async () => {
  await open('route', 'open:elfer');
  const before = valueOf(dayBars(1))!;
  act('route-load:stubai');
  const meanwhile = valueOf(dayBars(1))!;
  expect(meanwhile.map(({ height, soon }) => [height, soon])).toEqual(before.map(({ height }) => [height, true]));
  await settle();
  expect(valueOf(dayBars(1))!.some(({ soon }) => soon)).toBe(false);
});

it('keeps the hills while the forecast along a flight loads, without a verdict', async () => {
  const hills = () => valueOf(dayBars(1))!.map(({ height, soon }) => [height, soon]);
  for (const [opens, sets] of [
    ['glide', 'tap:195912,129480'],
    ['route', 'route-load:stubai']
  ] as const) {
    use(feed);
    await open('open:elfer', opens);
    const before = hills();
    use(changed({ along: () => LOADING }));
    await go(sets);
    expect(hills(), opens).toEqual(before.map(([height]) => [height, true]));
  }
});

it('names whose hours they are during a drag', async () => {
  const nameAfter = async (...acts: readonly string[]): Promise<string | undefined> => {
    await open(...acts);
    const hand = finger(find('.hours')).down(200, 800).to(230, 800);
    await settle();
    const name = textOf('.bubble span');
    hand.up();
    await settle();
    return name;
  };
  expect([
    await nameAfter('open:elfer'),
    await nameAfter('open:elfer', 'glide'),
    await nameAfter('route', 'route-load:stubai'),
    /* over the bare map: the launch in the middle */
    await nameAfter()
  ]).toEqual(['Elfer', 'Elfer', 'Start', 'Seegrube']);
});

describe('the daylight', () => {
  const [JUNE, DECEMBER] = [Date.UTC(2026, 5, 19, 8), Date.UTC(2026, 11, 18, 9)];
  const on = (now: number): Feed => createSampleFeed({ assets, now, gaps: true });
  it('sets the hours of the day', async () => {
    for (const [now, ends] of [
      [JUNE, [5, 22]],
      [DECEMBER, [7, 17]]
    ] as const) {
      use(on(now));
      await open('open:elfer');
      expect([firstHour(), lastHour()]).toEqual(ends);
      expect(textsOf('.timebar .day:first-child .hour-number')).toEqual(dayHours().map(String));
    }
  });
  it('allows a late hour in June, and moves it to the last one of a short day', async () => {
    use(on(JUNE));
    await open('?site=47.09860,11.32430&t=2026-06-19T19:00Z');
    expect(S.t).toBe(21);
    use(on(DECEMBER));
    await settle();
    expect(S.t).toBe(17);
  });
});

describe('a launch in another time zone than the centre of the map', () => {
  const NOW = feed.clock({ lat: 47, lon: 11 }).ms(8);
  const VIENNA = clockAt('Europe/Vienna', NOW);
  /** One launch, and the border to another time zone 3 km east of it, where the map is centred. */
  async function across(zone: string): Promise<Spot> {
    await open('open:elfer');
    const site = S.site!;
    await open();
    [S.map.x, S.map.y] = [site.at[0] + 100, site.at[1]];
    const east = clockAt(zone, NOW);
    use(
      changed({
        launches: () => ready([site]),
        clock: ({ lon }) => (lon < site.lon + 0.04 ? VIENNA : east)
      })
    );
    S.saved = [site];
    await go('board', 'list:saved');
    return site;
  }
  it('opens with the hours of its own zone', async () => {
    await across('Europe/London');
    await go('open:elfer');
    const hours = [10, 13, 16];
    expect(hours.map(t => assess(S.site!, t).facts!.hour.at)).toEqual(hours.map(t => VIENNA.ms(t)));
  });
  it('has the same date and the same hours in the list and on its page', async () => {
    const byHour = (bars: Bars): ReadonlyMap<number, Bar> => new Map(dayHours().map((hour, i) => [hour, bars[i]!]));
    for (const [zone, pageDay, least] of [
      ['Europe/London', 1, 12],
      /* 23:00 there, on the day before */
      ['America/Los_Angeles', 0, 5]
    ] as const) {
      const site = await across(zone);
      const row = { spot: site, assessment: assess(site, NOON) };
      const listed = byHour(valueOf(barsFor({ shown: [row], more: 0 }, 0, 1))!);
      await go('open:elfer');
      const onPage = byHour(launchBars(S.site!, pageDay));
      const common = [...listed.keys()].filter(hour => onPage.has(hour));
      expect(common.length).toBeGreaterThan(least);
      expect(common.map(hour => listed.get(hour))).toEqual(common.map(hour => onPage.get(hour)));
    }
  });
  it.each(['route', 'glide'] as const)('keeps a %s start time across pans, links, and driver pickup', async kind => {
    const [x, y] = (await across('Europe/London')).at;
    const isRoute = kind === 'route';
    await go(
      ...(isRoute ? ['route', `route-set:${x},${y};${x + 200},${y}`] : ['open:elfer', 'glide', `tap:${x + 8},${y - 8}`])
    );
    [S.map.x, S.map.y, S.t] = [x + 100, y, 13];
    await settle();
    const startMs = msOf(S.t);
    for (const cx of [x, x + 100]) {
      [S.map.x, S.map.y] = [cx, y];
      await settle();
      expect(msOf(S.t)).toBe(startMs);
    }
    if (isRoute) {
      const points = S.route.points;
      const dragged = { history: [{ ...S.route, points }], points: [[x + 100, y], points[1]!], isDragged: true };
      Object.assign(S.route, dragged);
      await settle();
      expect(msOf(S.t)).toBe(startMs);
      Object.assign(S.route, { points, isDragged: false });
    }
    const param = isRoute ? 'routeAt' : 't';
    const query = () => writeLink(S, clockNow());
    const expected = new URLSearchParams(query()).get(param);
    for (let i = 0; i < 3; i++) {
      await open(query());
      expect(new URLSearchParams(query()).get(param)).toBe(expected);
    }
    const share = vi.fn(async (_data: ShareData) => {});
    vi.stubGlobal('navigator', { share });
    await go('show:pickup', 'send-driver');
    const { text, url } = share.mock.calls[0]![0];
    await open(new URL(url!).search);
    expect(text).toContain(textOf('.pickup-when b')!);
  });
});

describe('the trend of a day', () => {
  const trends = (): readonly (string | undefined)[] =>
    findAll('.timebar .days [role=tab]').map(tab => tab.querySelector<HTMLElement>('[data-turn]')?.dataset['turn']);
  let opened = 0;
  /** The trends of a launch, after the time in which they are calculated. Other limits, so that they are calculated again. */
  async function seen(source: Feed): Promise<ReturnType<typeof trends>> {
    use(source);
    await open();
    S.limits = { ...S.limits, gust: S.limits.gust + ++opened };
    await go('open:elfer');
    await pass(400);
    return trends();
  }
  const NONE = Array(7).fill(undefined);
  it('counts a change of three hours, a marginal hour as half, and no hour that one run does not have', async () => {
    /* by day: hours with rain or showers in the run before, and hours without a forecast now */
    const days = [
      { hours: 2, was: 6 },
      { hours: 3, was: 6 },
      { hours: 5, was: 0.5 },
      { hours: 6, was: 0, now: null },
      { hours: 6, was: 0.5 }
    ];
    const source = rain((t, isBefore) => {
      const { hours, was, now = 0 } = days[Math.floor(t / 24)] ?? { hours: 0, was: 0 };
      if (t % 24 < 9 || t % 24 >= 9 + hours) return 0;
      return isBefore ? was : now;
    });
    expect((await seen(source)).slice(0, 5)).toEqual([undefined, 'up', undefined, undefined, 'up']);
  });
  it('is up for a drier day and down for a wetter one', async () => {
    const source = rain((t, isBefore) => (t < 48 === isBefore ? 6 : 0));
    expect((await seen(source)).slice(0, 4)).toEqual(['up', 'up', 'down', 'down']);
  });
  it('loads the run before only once the newest one is complete', async () => {
    const asked: unknown[] = [];
    const week: Feed['week'] = (place, choice, first) => {
      asked.push(choice.before);
      return ready(valueOf(feed.week(place, choice, first))!, LOADING);
    };
    await seen(changed({ week }));
    expect(new Set(asked)).toEqual(new Set([undefined]));
  });
  it('waits for the run before, compares runs of one model, and loads none with data saver', async () => {
    const both = rain((_t, isBefore) => (isBefore ? 6 : 0));
    const week = vi.fn((...how: Parameters<Feed['week']>) => (how[1].before ? blank('failed') : both.week(...how)));
    expect(await seen(changed({ week }, both))).toEqual(NONE);
    const models = week.mock.calls.flatMap(([, { model, before }]) => (before ? [model] : []));
    expect(new Set(models)).toEqual(new Set(['icon-eu', 'gfs']));
    expect((await seen(both)).slice(0, 4)).toEqual(['up', 'up', 'up', 'up']);
    saveData();
    expect(await seen(both)).toEqual(NONE);
  });
  it('does not re-queue failed or unavailable earlier runs, and recovers when they become available', async () => {
    const both = rain((_t, isBefore) => (isBefore ? 6 : 0));
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    use(changed({ week: (...how) => (how[1].before ? blank('failed') : both.week(...how)) }, both));
    await open();
    S.limits = { ...S.limits, gust: S.limits.gust + ++opened };
    await go('open:elfer');
    timeout.mockClear();
    for (let i = 0; i < 3; i++) {
      expect(trendOf(0)).toBe(0);
      render();
      drawNow();
    }
    expect(timeout).not.toHaveBeenCalled();
    /* when the earlier run recovers, the trend is calculated without requiring a key change */
    use(both);
    await pass(500);
    expect(trends().slice(0, 4)).toEqual(['up', 'up', 'up', 'up']);
  });
});

describe('an app that stays open', () => {
  const HOUR = 3_600_000;
  /** Ten minutes before midnight. */
  const NIGHT = Date.UTC(2026, 7, 13, 21, 50);
  /** Opens a screen at a time, then lets hours pass. */
  async function stay(hours: number, t: number, ...acts: readonly string[]): Promise<void> {
    const at = (now: number): void => use(changed({ clock: () => clockAt('Europe/Vienna', now) }));
    at(NIGHT);
    await open(...acts);
    S.t = t;
    await settle();
    at(NIGHT + hours * HOUR);
    tick();
  }
  it('keeps the shown day at midnight, with its weather and its name', async () => {
    await stay(1, 24 + NOON, 'open:elfer', 'page:windgram');
    await settle();
    expect([S.t, dayLabel(0).long, dayLabel(0).number]).toEqual([NOON, 'Friday', 14]);
    expect(airOfDay(S.site!, 0).airs[0]!.hour.at).toBe(msOf(firstHour()));
  });
  it('changes to today when the shown day is over, and keeps the exact start of a route', async () => {
    await stay(11, 18, 'open:elfer');
    await settle();
    expect([S.t, dayLabel(0).number]).toEqual([18, 14]);
    await stay(1, 24 + 11.25, 'route', 'route-load:stubai');
    await settle();
    expect(S.t).toBe(11.25);
  });
  it('has the right days in the first draw after midnight', async () => {
    const texts = (): readonly string[] =>
      findAll('*').map(el => el.getAttribute('aria-label') ?? (el.children.length ? '' : (el.textContent ?? '')));
    for (const acts of [[], ['open:elfer'], ['board'], ['route', 'route-load:stubai']]) {
      await stay(1, 24 + NOON, ...acts);
      render();
      drawNow();
      const first = texts();
      await settle();
      const later = new Set(texts());
      /* the hours of a route on the new last day take a moment */
      expect(
        first.filter(text => !later.has(text) && !/loading/i.test(text)),
        acts.join()
      ).toEqual([]);
    }
  });
});
