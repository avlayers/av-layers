/** Data that are loading, missing, old, or from another source: they are named, and never shown as calm, dry or in limits. */
import { describe, expect, it } from 'vitest';
import { blank, clockAt, LOADING, mapReading, ready, valueOf, waitingFeed, type Feed, type Reading } from '@av/feed';
import { bareSpot, kmh, lengthOf, type Spot } from '@av/pilot';
import { valleyOf, type Hour } from '@av/air';
import { HOUR_MS } from '@av/air/math';
import { fromRun } from '../../../packages/feed/src/standin.ts';
import { noon, QUIET } from '../../../packages/pilot/test/noon.ts';
import { assess } from '../src/core/assessment.ts';
import { barsOf, dayVerdictText } from '../src/core/bar.ts';
import { dayBars, launchBars, viewBars } from '../src/core/bars.ts';
import { invalidate } from '../src/core/feed.ts';
import { hourAt } from '../src/core/forecast.ts';
import { S } from '../src/core/state.ts';
import { dayHours } from '../src/core/time.ts';
import { glideNow } from '../src/glide/model.ts';
import { reachPaint } from '../src/glide/reach/index.ts';
import { launchesInView } from '../src/map/launches.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { momentOf, windBetween } from '../src/paint/moment.ts';
import { placeOf } from '../src/paint/place.ts';
import { launchShot } from '../src/share/shot/index.ts';
import {
  changed,
  eachHour,
  feed,
  find,
  findAll,
  go,
  has,
  headMark,
  meteogramRows,
  namesOf,
  NOON,
  open,
  settle,
  textOf,
  textsOf,
  use,
  withHours
} from './app.ts';
import { inkOn } from './pens.ts';
import { calm, calmWeek, STORM, type Weather } from './weather.ts';

const change = async (doors: Partial<Feed>): Promise<void> => {
  use(changed(doors));
  await settle();
};
const marks = (): readonly (string | null)[] => namesOf('.mark-pin[data-mark^="pin:"]');
/** A goal that a glide from Elfer reaches. */
const GOAL = 'tap:195912,129480';

describe('while data are loading', () => {
  it('the app stands without a feed, and fills once it is connected', async () => {
    use(waitingFeed());
    await open();
    expect(marks()).toEqual([]);
    use(feed);
    await settle();
    expect(marks().length).toBeGreaterThan(5);
  });
  it('marks keep their places and say so', async () => {
    await open();
    const order = (): readonly string[] => launchesInView().map(({ spot }) => spot.id);
    const before = order();
    await change({ launchHours: () => LOADING, week: () => LOADING });
    expect([marks().length > 5, marks().every(name => name!.endsWith(', Loading')), order()]).toEqual([
      true,
      true,
      before
    ]);
  });
  it('a launch has its current hour from the map, and its page waits for the day', async () => {
    const isWaiting = (): boolean => has('.picture-wait');
    use(changed({ week: () => LOADING }));
    await open('open:elfer');
    expect([headMark(), isWaiting(), textOf('.sky')]).toEqual(['ok', false, expect.stringMatching(/\d{4}/)]);
    await go('page:windgram');
    expect(isWaiting()).toBe(true);
    /* without data for the map */
    await go('page:');
    use(changed({ week: () => LOADING, launchHours: () => LOADING }));
    await settle();
    expect(isWaiting()).toBe(true);
    use(withHours((hour, { t }) => (t === NOON ? hour : undefined)));
    await settle();
    expect(isWaiting()).toBe(false);
    const known = valueOf(dayBars(0))!.filter(bar => !bar.soon);
    expect(known.map(bar => bar.verdict)).toEqual(['ok']);
  });
  it('drops a withdrawn map hour from the page while the replacement loads or fails', async () => {
    let missing: Reading<never> | undefined;
    let withdrawn = false;
    const map = withHours(hour => hour && fromRun({ ...hour }, () => withdrawn));
    use(changed({ week: () => missing ?? LOADING, launchHours: (...args) => missing ?? map.launchHours(...args) }));
    await open('open:elfer');
    const previous = hourAt(S.site!, NOON);
    expect(headMark()).toBe('ok');
    missing = LOADING;
    invalidate();
    await settle();
    expect(hourAt(S.site!, NOON)).toBe(previous);
    withdrawn = true;
    for (missing of [LOADING, LOADING, blank('failed')]) {
      invalidate();
      await settle();
      expect(hourAt(S.site!, NOON)).toBe(missing.state === 'loading' ? undefined : null);
      expect(headMark()).toBe(missing.state === 'loading' ? 'wait' : 'unknown');
    }
  });
  it('a launch stands above the ground of the forecast until the terrain has loaded', async () => {
    const valley = async (relief: Feed['relief']): Promise<number> => {
      use(changed({ relief }));
      await open('open:elfer');
      return valleyOf(placeOf(S.site!));
    };
    expect(await valley(() => LOADING)).toBe(hourAt(S.site!, NOON)!.ground);
    expect(await valley(feed.relief)).toBeLessThan(S.site!.alt - 300);
    /* the same at every hour, also where a coarser model takes over */
    const models = withHours((hour, { t }) => hour && { ...hour, ground: t < 48 ? 1500 : 1000 });
    use(changed({ relief: () => LOADING }, models));
    const valleys: number[] = [];
    for (const t of [NOON, NOON + 72]) {
      S.t = t;
      await settle();
      valleys.push(valleyOf(placeOf(S.site!)));
    }
    expect(valleys).toEqual([1500, 1500]);
  });
  it('the time bar waits for the launches, and a route for the forecast along it', async () => {
    use(changed({ launches: () => LOADING }));
    await open();
    expect(viewBars(0)).toBe(LOADING);
    const dayWith = async (along: Feed['along']): Promise<string> => {
      use(changed({ along }));
      await open('route', 'route-load:stubai');
      return dayVerdictText(barsOf(dayBars(0)));
    };
    expect([await dayWith(() => LOADING), await dayWith(() => blank('outside'))]).toEqual(['Loading', 'No data']);
  });
  it('pictures and links wait, and nothing is called missing', async () => {
    const LINK = '?site=47.09860,11.32430&sent=2026-08-12T18:00Z';
    const isWaiting = (): boolean => has(':is(.picture-wait, .shot[data-wait])');
    for (const acts of [['open:elfer', 'show:share'], [LINK]]) {
      use(changed({ week: () => LOADING }));
      await open(...acts);
      const words = document.body.textContent;
      expect([isWaiting(), /No data|No forecast|Not known/.test(words)], acts.join()).toEqual([true, false]);
      use(feed);
      await settle();
      expect(isWaiting()).toBe(false);
    }
  });
  it('the list of launches is not empty', async () => {
    for (const [launches, isEmpty] of [
      [LOADING, false],
      [ready([]), true]
    ] as const) {
      use(changed({ launches: () => launches }));
      await open('list:view', 'board');
      expect([has('.board-list .loading'), has('.board-list .board-none')]).toEqual([!isEmpty, isEmpty]);
    }
  });
});

describe('an hour that is not known', () => {
  it('is hatched in the meteogram and passes no check', async () => {
    const later = dayHours().filter(hour => hour >= 15).length;
    /** Hatched hours of the wind, the cloud and the rain. */
    const hatchedIn = async (more: Weather | null): Promise<readonly number[]> => {
      use(withHours((hour, { t }) => (t % 24 < 15 ? hour && calm(hour) : hour && more && calm(hour, more))));
      await open('open:elfer', 'page:meteogram');
      const rows = find('[data-section=meteogram] svg').innerHTML.split('class="row-line"');
      return ['Wind at launch', 'Cloud', 'Rain'].map(
        name => (rows.find(row => row.includes(`data-hold="${name}`)) ?? '').split('class="unknown-hours"').length - 1
      );
    };
    expect(await hatchedIn({})).toEqual([0, 0, 0]);
    expect(await hatchedIn({ rain: null })).toEqual([0, 0, later]);
    expect(await hatchedIn(null)).toEqual([later, later, later]);
    use(withHours(() => null));
    await settle();
    expect(Object.values(meteogramRows()).filter(row => row.endsWith('in limits'))).toEqual([]);
    const [passed, unknown] = ['.no-value', '.hour-box.unknown'].map(mark =>
      findAll(`[data-section=meteogram] ${mark}`)
    );
    expect([passed!.length, unknown!.length]).toEqual([0, dayHours().length]);
  });
  it('has a sign in the windgram once the forecast has loaded', async () => {
    use(changed({ week: () => LOADING }));
    await open('open:elfer', 'page:windgram');
    expect(has('.sky [data-hold="No data"]')).toBe(false);
    use(withHours(() => null));
    await settle();
    expect(has('.sky [data-hold="No data"]')).toBe(true);
  });
  it('is not between two known ones in the minutes around it', async () => {
    use(withHours((hour, { t }) => (t % 24 === 14 ? null : hour && calm(hour))));
    await open('open:elfer');
    const spot = S.site!;
    const isKnownAt = (t: number): readonly boolean[] => {
      const { wind, gust } = momentOf(spot, t);
      return [wind !== null, gust !== null, windBetween(spot, spot.alt + 500, t) !== null];
    };
    expect([13.4, 13.6, 14, 14.4, 14.6].map(isKnownAt)).toEqual(
      [true, false, false, false, true].map(is => Array(3).fill(is))
    );
  });
  it('is marked on the pages of a route', async () => {
    use(withHours((hour, { t }) => (t > 10 ? null : hour)));
    await open('route', 'route-load:stubai', 'route-page:legs');
    expect(namesOf('.leg').at(-1)).toMatch(/no wind data, no lift data/);
  });
  it('makes a glide unknown, from a launch and from any place', async () => {
    const PLANS = [
      ['open:elfer', 'glide', GOAL],
      ['open:elfer', 'glide', 'glide-route', 'route-pick:0', 'route-glide', GOAL]
    ];
    const windless = (hour: Hour): Hour => ({
      ...{ ...hour, u: null, v: null, gust: null },
      levels: hour.levels.map(level => ({ ...level, u: null, v: null }))
    });
    for (const acts of PLANS) {
      use(eachHour(hour => calm(hour)));
      await open(...acts);
      expect([S.pane, headMark()]).toEqual(['glide', 'ok']);
      use(changed({ winds: () => ready({ at: () => null }) }, eachHour(windless)));
      await settle();
      expect(
        [
          headMark(),
          textOf('.head .numbers small'),
          has('.glide-picture .arrival-line'),
          reachPaint(),
          glideNow()!.map.wind
        ],
        S.glide.from!.spot?.name
      ).toEqual(['unknown', '–', false, null, null]);
      if (!acts.includes('glide-route')) expect(inkOn(mapStage()!.sheet('lines').canvas)).toEqual([]);
    }
  });
  it('of the ground under a glide is on the time bar too, and not loading for ever', async () => {
    await open('open:elfer');
    use(changed({ relief: () => blank('failed') }));
    await go('glide');
    expect(dayBars(0)).toEqual(blank('failed'));
  });
  it('is named in the text of a day and in a message', async () => {
    const said = async (more: Weather): Promise<readonly (string | undefined)[]> => {
      use(eachHour(hour => calm(hour, more)));
      await open('open:elfer');
      const [, message] = /13:00: ([^.]*)\./.exec(launchShot(S.site!, S.t).text) ?? [];
      return [dayVerdictText(launchBars(S.site!, 0)), message];
    };
    const [day] = await said({});
    expect(day).toMatch(/^In limits \d+–\d+$/);
    expect(await said({ rough: 'outlook' })).toEqual([`${day}: Day 4 or later`, 'In limits, Day 4 or later']);
    expect(await said({ storm: null, risks: null })).toEqual([`${day}: No storm data`, 'In limits, No storm data']);
    /* for some hours only */
    use(eachHour((hour, t) => calm(hour, t % 24 === 15 ? { gust: null } : {})));
    await settle();
    expect(dayVerdictText(launchBars(S.site!, 0))).toBe(`${day}. 15: No gust data`);
  });
});

describe('the page for the driver', () => {
  const note = async (more: Weather, from = 0): Promise<string | undefined> => {
    use(eachHour((hour, t) => calm(hour, t % 24 >= from ? more : {})));
    await open('route', 'route-set:195900,128900;195912,128900', 'show:pickup');
    return textOf('p.pickup-note');
  };
  it('reports a dry day only if every hour was checked', async () => {
    expect(await note({})).toBe('No rain or storms');
    for (const more of [{ storm: null, risks: null }, { rain: null }, { rough: 'outlook' }] as const)
      expect(await note(more), JSON.stringify(more)).toBeUndefined();
  });
  const evening = 'Thu 13, 20:10 19:50–20:50';
  it.each([
    [19, 22, null, evening, 'Thunderstorm from 21:00'],
    [20, 22, null, 'Thu 13, 21:10 20:50–21:50', 'Thunderstorm from 21:00'],
    [19, 21, null, evening, 'Thunderstorm from 20:00'],
    [19, null, null, evening, 'No rain or storms'],
    [19, null, 22, evening, undefined],
    [19, 22, 20, evening, 'Thunderstorm from 21:00'],
    [6, 5, null, 'Thu 13, 07:10 06:50–07:50', 'Thunderstorm'],
    [13, 19, null, 'Thu 13, 14:10 13:50–14:50', 'Dry until 18:00']
  ] as const)('checks pickup from %i with storm at %s and gap at %s', async (start, storm, gap, when, expected) => {
    use(withHours((hour, { t }) => (t === gap ? null : hour && calm(hour, t === storm ? STORM : {}))));
    await open('route', 'route-load:stubai', 'route-ground');
    S.t = start;
    await go('show:pickup');
    expect(textOf('.pickup-when')).toBe(when);
    expect(textOf('.pickup-note')?.split(',')[0]).toBe(expected);
  });
  it.each([
    ['Asia/Kolkata', 19, Date.UTC(2026, 7, 13, 12), 'Thunderstorm'],
    ['Asia/Kolkata', 19, Date.UTC(2026, 7, 13, 17), 'Thunderstorm from 21:30'],
    ['Asia/Kathmandu', 13, Date.UTC(2026, 7, 13, 13), 'Dry until 17:45'],
    // The second 02:00 at the end of summer time.
    ['Europe/Vienna', 3, Date.UTC(2026, 9, 25, 1), 'Thunderstorm']
  ] as const)('checks forecast intervals in %s from %i with storm at %i', async (zone, start, storm, expected) => {
    const clock = clockAt(zone, storm);
    const at = (ms: number) => noon(Math.ceil(ms / HOUR_MS) * HOUR_MS === storm ? STORM : {});
    use(changed({ clock: () => clock, week: () => ready({ at, run: () => null }) }));
    await open('route', 'route-load:stubai', 'route-ground');
    S.t = start;
    await go('show:pickup');
    expect(textOf('.pickup-note')?.split(',')[0]).toBe(expected);
  });
  it('checks past midnight when the landing window crosses it', async () => {
    use(withHours((hour, { t }) => hour && calm(hour, t === 25 ? STORM : {})));
    await open('route', 'route-load:stubai', 'route-ground');
    S.t = 20;
    S.route.speed = lengthOf(S.route.points) / (3 * 3600);
    await go('show:pickup');
    expect(textOf('.pickup-when')).toBe('Thu 13, 23:00 22:30–23:30');
    expect(textOf('.pickup-note')).toMatch(/^Thunderstorm from 00:00/);
  });
  it('checks the window of the scheduled XC arrival', async () => {
    use(withHours((hour, { t }) => hour && calm(hour, t === 17 ? STORM : {})));
    await open('route', 'route-page:xc', 'route-xc:fai', 'show:pickup');
    expect(find('.pickup-when').dataset['hold']).toBe('Landing, XC schedule');
    expect(textOf('.pickup-when')).toBe('Thu 13, 14:30 14:10–15:10');
    expect(textOf('.pickup-note')).toMatch(/^Thunderstorm from 16:00/);
  });
  it('reports showers and storms from the start of the first wet hour', async () => {
    expect(await note({ risks: { ...QUIET, showers: 2 } }, 17)).toBe('Dry until 16:00');
    expect(await note({ rain: 0.25 }, 13)).toBe('Light rain from 12:00, early or other landing possible');
    expect(await note({ risks: { ...QUIET, storm: 2 } }, 13)).toMatch(/^Storms nearby from 12:00/);
    expect(await note({ storm: 1 }, 14)).toMatch(/^Thunderstorm from 13:00/);
    /* it began before the first hour */
    expect(await note({ rain: 0.25 })).toBe('Light rain, early or other landing possible');
  });
});

const elfer = { id: '47.09860,11.32430', name: 'Elfer', area: '', lat: 47.0986, lon: 11.3243 };

describe('a glide link without a listed launch', () => {
  const link = `?glide=${elfer.id}`;
  it('keeps a saved launch closed when its list fails or no longer includes it', async () => {
    await open();
    S.saved = [bareSpot({ ...elfer, kind: 'launch', name: 'Elfer (Closed)' })];
    for (const list of [blank('failed'), ready([])]) {
      use(changed({ launches: () => list }, calmWeek()));
      await go(link);
      expect(glideNow()).toMatchObject({
        start: { spot: { id: elfer.id, kind: 'launch', closed: true } },
        verdict: 'no',
        reason: 'closed',
        soft: false
      });
    }
  });
  it('offers retry for a failed launch list and uses the slope once the list is known empty', async () => {
    use(changed({ launches: () => blank('failed') }, calmWeek()));
    await open(link);
    expect(glideNow()).toBeNull();
    expect(has('.nothing [data-act=retry]')).toBe(true);
    await change({ launches: () => ready([]) });
    expect(glideNow()?.start.spot?.kind).toBe('pin');
  });
  it('cannot rule out a closure from a renamed launch alone', async () => {
    use(changed({ launches: () => blank('failed') }, calmWeek()));
    await open();
    const renamed = bareSpot({ ...elfer, kind: 'launch', name: 'Private' });
    S.saved = [renamed];
    await go(link);
    expect(glideNow()).toBeNull();
    S.saved = [];
    S.glide.from = { at: renamed.at, spot: renamed };
    await settle();
    expect(glideNow()).toBeNull();
  });
  it('allows a start in the air when the list fails', async () => {
    use(changed({ launches: () => blank('failed') }, calmWeek()));
    await open(`${link}&glidePolar=8,36,300,0,0`);
    expect(glideNow()?.start).toMatchObject({ isInAir: true, spot: null });
  });
});

it('launches need a height for a verdict, and wind directions for a complete one', async () => {
  const without = (part: Partial<Spot>): Feed =>
    changed({
      launches: view => mapReading(feed.launches(view), all => all.map(spot => bareSpot({ ...spot, ...part }))),
      spot: () => blank('failed')
    });
  use(without({}));
  await open('board');
  const known = findAll('.board-row .mark').map(({ dataset: { verdict, soft } }) => [verdict !== 'unknown', soft]);
  expect([known.length > 3, new Set(known.map(String))]).toEqual([true, new Set(['true,'])]);
  use(without({ alt: 0 }));
  await open();
  S.saved = [bareSpot({ ...elfer, kind: 'launch' })];
  await go('board');
  expect([marks().length > 3, marks().every(name => name!.endsWith(', No launch data'))]).toEqual([true, true]);
  expect(assess(S.saved[0]!, NOON).call.verdict).toBe('unknown');
  await go(`open:${elfer.id}`);
  expect([S.site, has('.nothing [data-act=retry]')]).toEqual([null, true]);
  use(feed);
  await settle();
  expect(S.site?.alt).toBe(1790);
});
it('gusts that no model has are not calm', async () => {
  use(eachHour(hour => calm(hour, { speed: 12, gust: null })));
  await open('open:elfer', 'page:windgram');
  expect(assess(S.site!, NOON).call).toMatchObject({ verdict: 'ok', soft: true });
  /* above the windgram, and beside the launch in it */
  const beside = textsOf('[data-section=windgram] .on-plate').filter(text => text.includes('?'));
  expect([textOf('.values > div'), beside]).toEqual([expect.stringContaining('12 (?) km/h'), ['12(?)']]);
  use(eachHour(hour => calm(hour, { speed: 12, gust: kmh(60) })));
  await settle();
  expect(assess(S.site!, NOON).call.verdict).toBe('no');
});
