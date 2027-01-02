/** What the status chip says, and the words for a missing signal on every screen. */
import { describe, expect, it } from 'vitest';
import { blank, LOADING, mapReading, ready, valueOf, type Feed, type Reading, type Run } from '@av/feed';
import { clockNow, S } from '@av/state/testing';
import { launchesInView } from '../src/map/launches.ts';
import {
  changed,
  DESKTOP,
  feed,
  find,
  findAll,
  go,
  has,
  nameOf,
  namesOf,
  NOON,
  open,
  resize,
  settle,
  tap,
  textOf,
  use
} from './app.ts';

const change = async (doors: Partial<Feed>): Promise<void> => {
  use(changed(doors));
  await settle();
};
const isLoading = (): boolean => has('.app > .loading, .app > [role=status] > .loading');
/** A goal that a glide from Elfer reaches. */
const GOAL = 'tap:195912,129480';

describe('the status chip', () => {
  const chip = (): string | null => nameOf('.signal button');
  const inspect = async (): Promise<void> => {
    await tap('.signal button');
    await settle();
  };
  /** Only some layers of the map return this. */
  const layersAre = (ids: readonly string[], answer: Reading<never>): Partial<Feed> => ({
    field: (id, ...how) => (ids.includes(id) ? answer : feed.field(id, ...how))
  });
  /** The week from another run. */
  const runIs = (own: Partial<Run>, rest?: Reading<never>): Partial<Feed> => ({
    week(...how) {
      const week = mapReading(feed.week(...how), ({ at, run }) => ({
        at,
        run: (ms: number) => ({
          ...run(ms)!,
          ...(own.cycle !== undefined && own.forced === undefined ? { forced: own.cycle } : {}),
          ...own
        })
      }));
      return week.state === 'ready' && rest ? ready(week.value, rest) : week;
    }
  });
  it('names the run inside a shared card, independently of its sent time', async () => {
    await open('?site=47.09860,11.32430&sent=2026-08-13T06:00Z');
    expect(textOf('.shared')).toContain('Sent 08:00');
    expect(has('.shared [role=status]')).toBe(false);
    const cycle = Date.UTC(2026, 7, 12, 12);
    for (const [info, label] of [
      [{ late: true }, 'New forecast late. Showing Wed 14:00'],
      [{ isBehind: true }, 'Newer forecast not loaded. Showing Wed 14:00'],
      [{ isStored: true }, 'Saved forecast from Wed 14:00']
    ] as const) {
      await change(runIs({ cycle, ...info }));
      expect(textOf('.shared [role=status]')).toContain(label);
      expect(find('.shared [role=status]').closest('[inert]')).toBeNull();
    }
    S.model = 'arome';
    await change(runIs({ cycle, name: 'GFS', model: 'gfs', late: true }, blank('failed')));
    const words = textOf('.shared');
    for (const reason of [
      'Part of the forecast missing',
      'Selected model',
      'Showing GFS',
      'New forecast late',
      'Sent 08:00'
    ])
      expect(words).toContain(reason);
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
      expect(chip()).toBe('Missing on the map: rain, clouds, airspace. Details');
      await go('over:cloud');
      expect(chip()).toBe('Missing on the map: rain, airspace. Details');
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
  it('says where the map data end, and a tap keeps the day', async () => {
    /* in the evening of the second day, and in the night after it */
    for (const end of [20, 25]) {
      const mapUntil = feed.clock({ lat: 47, lon: 11 }).ms(24 + end);
      const runs: Feed['runs'] = place => mapReading(feed.runs(place), all => all.map(run => ({ ...run, mapUntil })));
      use(changed({ runs }));
      await open('day:3');
      expect([textOf('.signal'), chip()]).toEqual(['–Fri 14', 'No map after Fri 14. Retry']);
      await tap('.signal button');
      expect(S.t).toBe(3 * 24 + NOON);
    }
  });
  it('names only airspace after that', async () => {
    const runs: Feed['runs'] = place => mapReading(feed.runs(place), all => all.map(run => ({ ...run, mapUntil: 0 })));
    const field: Feed['field'] = () => blank('outside');
    use(changed({ runs, field, airspace: () => blank('failed') }));
    await open('over:rain', 'over:airspace');
    expect(chip()).toMatch(/^No map after .*\. Missing on the map: airspace\. Details$/);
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
    expect([textOf('.signal'), chip()]).toEqual(['20 h', 'New forecast late. Showing Wed 14:00. Retry']);
    await tap('.signal button');
    expect(textOf('.toast')).toBe('New forecast late. Showing Wed 14:00');
    await change({ ...runIs({ cycle: TODAY }), online: false });
    expect(chip()).toBe('No signal. Forecast from 08:00. Retry');
    await change(runIs({ cycle: TODAY, isStored: true }));
    expect(chip()).toBe('Saved forecast from 08:00. Retry');
    await change(runIs({ cycle: TODAY }));
    expect(chip()).toBeNull();
    await change(runIs({ cycle: TODAY, isBehind: true }));
    expect(chip()).toBe('Newer forecast not loaded. Showing 08:00. Retry');
    await change(runIs({ cycle: TODAY }));
    expect(chip()).toBeNull();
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
    expect([textOf('.signal'), chip()]).toEqual(['08:00–', 'Forecast starts 08:00. Details']);
    await inspect();
    expect(S.t).toBe(7);
    await tap('dialog[open] [data-act=now]');
    expect(chip()).toBeNull();
  });
  it('uses the active start when an earlier model is listed but missing from the week', async () => {
    await open('over:rain');
    const start = clockNow().ms(14);
    const week: Feed['week'] = (...how) =>
      mapReading(feed.week(...how), source => ({
        start,
        at: ms => (ms < start ? null : source.at(ms)),
        run: ms => (ms < start ? null : source.run(ms))
      }));
    await change({ week, ...layersAre(['storm'], blank('failed')) });
    expect(chip()).toBe('Forecast starts 14:00. Missing on the map: rain. Details');
    await change({ week: (...how) => ready(valueOf(week(...how))!, blank('failed')) });
    expect(chip()).toBe('Forecast not loaded. Retry');
    S.t = 14;
    await change({ week });
    expect(chip()).toBeNull();
  });
  it('says that times are those of the device if the time zone of the place is not known', async () => {
    await open();
    await change({ clock: at => ({ ...feed.clock(at), lack: blank('failed') }) });
    expect(chip()).toBe('Time zone not loaded. Times in the time zone of the device. Retry');
  });
  it('shows missing coverage, model substitution and age together', async () => {
    await open('over:airspace');
    S.model = 'arome';
    await change({
      ...runIs({ name: 'GFS', model: 'gfs', late: true }, blank('failed')),
      airspace: () => blank('failed')
    });
    await inspect();
    const details = textOf('dialog[open]');
    for (const reason of [
      'Part of the forecast missing',
      'Showing GFS',
      'Selected model',
      'New forecast late',
      'airspace',
      'Best model',
      'Retry'
    ])
      expect(details).toContain(reason);
    await tap('dialog[open] button');
    expect([S.model, S.t]).toEqual(['arome', NOON]);
  });
  it('pairs a missing time zone with the lack of a signal', async () => {
    await open();
    await change({ online: false, clock: at => ({ ...feed.clock(at), lack: blank('failed') }) });
    expect(chip()).toContain('Time zone not loaded');
    expect(chip()).toContain('No signal');
  });
  it('explains missing airspace and weather over a saved forecast offline', async () => {
    await open('over:airspace', 'over:rain', 'over:cloud');
    await change({
      online: false,
      airspace: () => blank('offline'),
      ...layersAre(['storm', 'cover'], blank('offline'))
    });
    expect(chip()).toContain('No signal');
    expect(findAll('.signal svg')).toHaveLength(2);
    await inspect();
    expect(textOf('dialog[open]')).toContain('Missing on the map: rain, clouds, airspace');
    await tap('dialog[open] button');
    expect([S.t, S.map.airspace]).toEqual([NOON, true]);
  });
  it('reports model substitution without changing the selection before confirmation', async () => {
    await open();
    S.model = 'arome';
    await change(runIs({ name: 'GFS', model: 'gfs' }));
    const label = 'Selected model has no forecast here at this time. Showing GFS. Details';
    expect([textOf('.signal'), chip()]).toEqual(['GFS', label]);
    await inspect();
    expect(S.model).toBe('arome');
    await tap('dialog[open] [data-act="model:"]');
    expect([S.model, chip()]).toEqual([null, null]);
    await change(runIs({ name: 'GFS' }, blank('failed')));
    expect(textOf('.signal')).toBe('GFS');
    await change({ week: () => blank('failed') });
    expect(chip()).toBe('Forecast not loaded. Retry');
  });
});
it('is a missing signal in the same words everywhere, and no missing forecast', async () => {
  const off = (): Reading<never> => blank('offline');
  const ofWeather = { week: off, day: off, launchHours: off, hoursAt: off, launchWeek: off, field: off, along: off };
  const lost = { ...ofWeather, airspace: off, wind: off, lines: off };
  const wrong: string[] = [];
  const look = async (...acts: readonly string[]): Promise<void> => {
    await open('layer:top', 'over:rain', ...acts);
    const app = find('.app');
    const signs = findAll('.app [data-hold]').map(({ dataset }) => dataset['hold']!);
    const all = [app.textContent, ...namesOf('.app [aria-label]'), ...signs];
    wrong.push(...all.filter(text => /no forecast|no data/i.test(text ?? '')).map(text => `${acts.join()}: ${text}`));
  };
  await open();
  const saved = launchesInView().slice(0, 3);
  /* the airspace alone, then everything */
  use(changed({ online: false, airspace: off }));
  await look('over:airspace', 'open:elfer', 'page:meteogram');
  expect(has('[data-section=meteogram] [data-hold="Airspace, no signal"]')).toBe(true);
  use(changed({ online: false, ...lost }));
  for (const page of ['meteogram', 'models', 'runs', 'info', 'windgram']) await look('open:elfer', `page:${page}`);
  expect([textOf('.signal'), nameOf('.key')]).toEqual(['2 h', expect.stringContaining('no signal')]);
  for (const acts of [['layers'], ['route', 'route-load:stubai'], ['route', 'route-page:saved'], ['glide', GOAL]])
    await look(...acts);
  for (const size of [undefined, DESKTOP]) {
    if (size) resize(size);
    S.saved = saved.map(({ spot }) => spot);
    await look('board');
    await look('board', 'list-week');
  }
  expect(wrong).toEqual([]);
});
