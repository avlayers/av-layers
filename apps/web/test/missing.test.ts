/** Data that are loading, missing, old, or from another source: they are named, and never shown as calm, dry or in limits. */
import { describe, expect, it } from 'vitest';
import {
  blank,
  LOADING,
  mapReading,
  ready,
  unserved,
  valueOf,
  waitingFeed,
  type Feed,
  type Reading,
  type Run
} from '@av/feed';
import { bareSpot, kmh, type Spot } from '@av/pilot';
import { valleyOf, type Hour } from '@av/sky';
import { QUIET } from '../../../packages/pilot/test/noon.ts';
import { assess } from '../src/core/assessment.ts';
import { barsOf, dayVerdictText } from '../src/core/bar.ts';
import { dayBars, launchBars, viewBars } from '../src/core/bars.ts';
import { clockNow } from '../src/core/clock.ts';
import { hourAt } from '../src/core/forecast.ts';
import { S } from '../src/core/state.ts';
import { dayHours } from '../src/core/time.ts';
import { launchesInView } from '../src/map/launches.ts';
import { momentOf, windBetween } from '../src/paint/moment.ts';
import { placeOf } from '../src/paint/place.ts';
import { launchShot } from '../src/share/shot/index.ts';
import {
  changed,
  DESKTOP,
  eachHour,
  feed,
  find,
  findAll,
  go,
  has,
  headMark,
  meteogramRows,
  nameOf,
  namesOf,
  NOON,
  open,
  resize,
  settle,
  tap,
  textOf,
  textsOf,
  use,
  withHours
} from './app.ts';
import { calm, type Weather } from './weather.ts';

const change = async (doors: Partial<Feed>): Promise<void> => {
  use(changed(doors));
  await settle();
};
const isLoading = (): boolean => has('.app > .loading');
const marks = (): readonly (string | null)[] => namesOf('.mark-pin[data-mark^="pin:"]');
/** A goal that a glide from Elfer reaches. */
const GOAL = 'tap:195912,129480';

describe('the status chip', () => {
  const chip = (): string | null => nameOf('.signal button');
  /** Only some layers of the map return this. */
  const layersAre = (ids: readonly string[], answer: Reading<never>): Partial<Feed> => ({
    field: (id, ...how) => (ids.includes(id) ? answer : feed.field(id, ...how))
  });
  /** The week from another run. */
  const runIs = (own: Partial<Run>, rest?: Reading<never>): Partial<Feed> => ({
    week(...how) {
      const week = mapReading(feed.week(...how), ({ at, run }) => ({
        at,
        run: (ms: number) => ({ ...run(ms)!, ...own })
      }));
      return week.state === 'ready' && rest ? ready(week.value, rest) : week;
    }
  });
  it('is hidden while everything is loaded', async () => {
    await open('over:airspace', 'over:rain', 'layer:climb');
    expect([chip(), isLoading()]).toEqual([null, false]);
  });
  it('names what is missing on the map, in both layouts', async () => {
    for (const size of [undefined, DESKTOP]) {
      if (size) resize(size);
      await open('over:airspace', 'over:cloud', 'over:rain');
      await change({ airspace: () => blank('failed'), ...layersAre(['storm', 'cover'], blank('failed')) });
      expect(chip()).toBe('Missing on the map: rain, clouds, airspace. Retry');
      await go('over:cloud');
      expect(chip()).toBe('Missing on the map: rain, airspace. Retry');
      use(feed);
    }
    await open();
    await change({ launchHours: (...how) => ready(valueOf(feed.launchHours(...how))!, blank('failed')) });
    expect(chip()).toBe('Missing on the map: launches. Retry');
  });
  it('says that a wide map has no airspace, and a tap goes closer', async () => {
    use(changed({ airspace: () => blank('outside') }));
    await open('over:airspace');
    expect(chip()).toBe('Zoom in for airspace');
    const { k } = S.map;
    await tap('.signal button');
    expect(S.map.k).toBeGreaterThan(k * 2);
  });
  it('says where the map data end, and a tap goes there', async () => {
    /* in the evening of the second day, and in the night after it */
    for (const end of [20, 25]) {
      const mapUntil = feed.clock({ lat: 47, lon: 11 }).ms(24 + end);
      const runs: Feed['runs'] = place => mapReading(feed.runs(place), all => all.map(run => ({ ...run, mapUntil })));
      use(changed({ runs }));
      await open('day:3');
      expect([textOf('.signal'), chip()]).toEqual(['No map after Fri 14', 'No map after Fri 14. Go there']);
      await tap('.signal button');
      expect(S.t).toBe(24 + NOON);
    }
  });
  it('names only airspace after that', async () => {
    const runs: Feed['runs'] = place => mapReading(feed.runs(place), all => all.map(run => ({ ...run, mapUntil: 0 })));
    const field: Feed['field'] = () => blank('outside');
    use(changed({ runs, field, airspace: () => blank('failed') }));
    await open('over:rain', 'over:airspace');
    expect(chip()).toMatch(/^No map after .*\. Missing on the map: airspace\. Go there$/);
  });
  it('is a loading line on the map and in the legend while a layer loads', async () => {
    await open('layer:climb');
    await change(layersAre(['climb'], LOADING));
    expect([isLoading(), find('.key').hasAttribute('data-wait')]).toEqual([true, true]);
  });
  it('has the time of an old forecast, with its day unless it is today', async () => {
    await open();
    const [YESTERDAY, TODAY] = [Date.UTC(2026, 7, 12, 12), Date.UTC(2026, 7, 13, 6)];
    await change(runIs({ late: true, cycle: YESTERDAY }));
    expect([textOf('.signal'), chip()]).toEqual(['Run 20 h old', 'New forecast late. Showing Wed 14:00. Retry']);
    await tap('.signal button');
    expect(textOf('.toast')).toBe('New forecast late. Showing Wed 14:00');
    await change({ ...runIs({ cycle: TODAY }), online: false });
    expect(chip()).toBe('No signal. Forecast from 08:00. Retry');
    await change(runIs({ cycle: TODAY, isStored: true }));
    expect(chip()).toBe('Saved forecast from 08:00. Retry');
    await change(runIs({ cycle: TODAY, isBehind: true }));
    expect(chip()).toBe('Newer forecast not loaded. Showing 08:00. Retry');
  });
  it('has the first hour of the forecast at a time before it', async () => {
    await open();
    const first = clockNow().ms(8);
    const from =
      <T>(read: (ms: number) => T) =>
      (ms: number) =>
        ms < first ? null : read(ms);
    S.t = 7;
    await change({
      runs: place => mapReading(feed.runs(place), runs => runs.map(run => ({ ...run, start: first }))),
      week: (...how) => mapReading(feed.week(...how), ({ at, run }) => ({ at: from(at), run: from(run) }))
    });
    expect([textOf('.signal'), chip()]).toEqual(['From 08:00', 'Forecast starts 08:00. Now']);
    await tap('.signal button');
    expect(chip()).toBeNull();
  });
  it('says that times are those of the device if the time zone of the place is not known', async () => {
    await open();
    await change({ clock: at => ({ ...feed.clock(at), lack: blank('failed') }) });
    expect(chip()).toBe('Time zone not loaded. Times in the time zone of the device. Retry');
  });
  it('names another model than the selected one, and a tap returns to the best model', async () => {
    await open();
    S.model = 'arome';
    await change(runIs({ name: 'GFS', model: 'gfs' }));
    const label = 'Selected model has no forecast here at this time. Showing GFS. Best model';
    expect([textOf('.signal'), chip()]).toEqual(['GFS', label]);
    await tap('.signal button');
    expect([S.model, chip()]).toEqual([null, null]);
    await change(runIs({ name: 'GFS' }, blank('failed')));
    expect(textOf('.signal')).toBe('GFS');
    await change({ week: () => blank('failed') });
    expect(chip()).toBe('Forecast not loaded. Retry');
  });
});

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
  it('a launch stands above the ground of the forecast until the terrain has loaded', async () => {
    const valley = async (relief: Feed['relief']): Promise<number> => {
      use(changed({ relief }));
      await open('open:elfer');
      return valleyOf(placeOf(S.site!));
    };
    expect(await valley(() => LOADING)).toBe(hourAt(S.site!, NOON)!.ground);
    expect(await valley(feed.relief)).toBeLessThan(S.site!.alt - 300);
  });
  it('the time bar waits for the launches, and a route for the forecast along it', async () => {
    const weeks = { launchWeeks: () => unserved('launch-weeks') };
    use(changed({ ...weeks, launches: () => LOADING }));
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
      return rows.slice(0, 3).map(row => row.split('class="unknown-hours"').length - 1);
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
  it('has a label in the windgram once the forecast has loaded', async () => {
    use(changed({ week: () => LOADING }));
    await open('open:elfer', 'page:windgram');
    expect(has('.sky .blank-label')).toBe(false);
    use(withHours(() => null));
    await settle();
    expect(textsOf('.sky .blank-label')).toContain('No data');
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
      use(eachHour(windless));
      await settle();
      expect(headMark(), S.glide.from!.spot?.name).toBe('unknown');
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
  it('reports showers and storms from the start of the first wet hour', async () => {
    expect(await note({ risks: { ...QUIET, showers: 2 } }, 17)).toBe('Dry until 16:00');
    expect(await note({ rain: 0.25 }, 13)).toBe('Light rain from 12:00, early or other landing possible');
    expect(await note({ risks: { ...QUIET, storm: 2 } }, 13)).toMatch(/^Storms nearby from 12:00/);
    expect(await note({ storm: 1 }, 14)).toMatch(/^Thunderstorm from 13:00/);
    /* it began before the first hour */
    expect(await note({ rain: 0.25 })).toBe('Light rain, early or other landing possible');
  });
});

it('launches need a height for a verdict, and wind directions for a complete one', async () => {
  const elfer = { id: '47.09860,11.32430', name: 'Elfer', area: '', lat: 47.0986, lon: 11.3243 };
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
  await open('open:elfer');
  expect(assess(S.site!, NOON).call).toMatchObject({ verdict: 'ok', soft: true });
  use(eachHour(hour => calm(hour, { speed: 12, gust: kmh(60) })));
  await settle();
  expect(assess(S.site!, NOON).call.verdict).toBe('no');
});
it('is a missing signal in the same words everywhere, and no missing forecast', async () => {
  const off = (): Reading<never> => blank('offline');
  use(changed({ online: false, week: off, launchHours: off, hoursAt: off, field: off }));
  await open('layer:top', 'over:rain', 'open:elfer', 'page:windgram');
  const text = find('.app').textContent;
  expect([textOf('.signal'), textOf('.key small')]).toEqual(['Run 2 h old', 'No signal']);
  expect(text).not.toMatch(/No forecast|No data/);
});
