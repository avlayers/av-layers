// @vitest-environment happy-dom
/** The status chip over the map covers offline, missing, substitute and outdated data. */
import { afterEach, describe, expect, it } from 'vitest';
import { blank, LOADING, mapReading, ready, valueOf, type Feed, type Reading, type Run } from '@av/feed';
import { connect } from '../src/core/feed.ts';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});
const change = async (doors: Partial<Feed>): Promise<void> => {
  connect(changed(feed, doors));
  await phone.settle();
};
const sign = (): string | null => root.querySelector('.signal button')?.getAttribute('aria-label') ?? null;
const isLoading = (): boolean => root.querySelector('.app > .loading') !== null;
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

describe('the status chip', () => {
  it('is hidden while everything is loaded', async () => {
    await phone.walk(['over:airspace', 'layer:climb']);
    expect([sign(), isLoading()]).toEqual([null, false]);
  });
  it('names overlays that failed', async () => {
    await phone.walk(['over:airspace', 'over:cloud']);
    await change({ airspace: () => blank('failed'), ...layersAre(['storm', 'cover'], blank('failed')) });
    expect(sign()).toBe('Missing on the map: rain, cloud, airspace. Try again');
    await phone.go('over:cloud');
    expect(sign()).toBe('Missing on the map: rain, airspace. Try again');
  });
  it('says that a wide map has no airspace, and a tap goes closer', async () => {
    connect(changed(phone.feed, { airspace: () => blank('outside') }));
    await phone.walk(['over:airspace']);
    expect(sign()).toBe('Zoom in for airspace');
    const { k } = S.map;
    root.querySelector<HTMLElement>('.signal button')!.click();
    await phone.settle();
    expect(S.map.k).toBeGreaterThan(k * 2);
    connect(changed(phone.feed, { airspace: () => blank('outside'), field: () => blank('failed') }));
    await phone.settle();
    expect(sign()).toBe('Missing on the map: rain. Zoom in for airspace. Try again');
  });
  it('names the launches if their hours failed, also in part', async () => {
    await phone.walk([]);
    await change({ launchHours: (...how) => ready(valueOf(feed.launchHours(...how))!, blank('failed')) });
    expect(sign()).toBe('Missing on the map: launches. Try again');
  });
  it('shows progress on the map and in the legend while a layer loads', async () => {
    await phone.walk(['layer:climb']);
    await change(layersAre(['climb'], LOADING));
    expect([isLoading(), root.querySelector('.key')?.hasAttribute('data-wait')]).toEqual([true, true]);
  });
  it('gives the time of the run, with the day unless it is today', async () => {
    await phone.walk([]);
    const YESTERDAY = Date.UTC(2026, 7, 12, 12);
    await change({ ...runIs({ late: true, cycle: YESTERDAY }) });
    expect(root.querySelector('.signal')?.textContent).toBe('Wed 14:00');
    expect(sign()).toBe('New forecast late. Showing Wed 14:00. Try again');
    const TODAY = Date.UTC(2026, 7, 13, 6);
    await change({ ...runIs({ cycle: TODAY }), online: false });
    expect(sign()).toBe('Offline. Forecast from 08:00. Try again');
    await change(runIs({ cycle: TODAY, isStored: true }));
    expect(sign()).toBe('Saved forecast from 08:00. Try again');
    await change(runIs({ cycle: TODAY, isBehind: true }));
    expect(sign()).toBe('Newer forecast not loaded. Showing 08:00. Try again');
  });
  it('says that times are those of the phone if the time zone of the place is not known', async () => {
    await phone.walk([]);
    const zoneIs = (lack: Reading<never>) => change({ clock: at => ({ ...feed.clock(at), lack }) });
    await zoneIs(LOADING);
    expect([isLoading(), sign()]).toEqual([true, null]);
    await zoneIs(blank('failed'));
    expect([isLoading(), sign()]).toEqual([false, 'Time zone not loaded. Times of this phone. Try again']);
  });
  it('names the model that replaces the selected one, and a tap returns to the best model', async () => {
    await phone.walk([]);
    S.model = 'arome';
    await change(runIs({ name: 'GFS', model: 'gfs' }));
    expect([root.querySelector('.signal')?.textContent, sign()]).toEqual([
      'GFS',
      'Chosen model not available here. Showing GFS. Use the best model'
    ]);
    root.querySelector<HTMLElement>('.signal button')!.click();
    await phone.settle();
    expect([S.model, sign()]).toEqual([null, null]);
  });
  it('names the model that replaces one that failed', async () => {
    await phone.walk([]);
    await change(runIs({ name: 'GFS' }, blank('failed')));
    expect(root.querySelector('.signal')?.textContent).toBe('GFS');
    await change({ week: () => blank('failed') });
    expect(sign()).toBe('Forecast not loaded. Try again');
  });
});
it('is the same in the wide layout', async () => {
  Object.assign(frame, { w: 1400, h: 900 });
  await phone.walk(['over:airspace']);
  await change({ airspace: () => blank('failed') });
  expect([root.querySelector('.wide') !== null, sign()]).toEqual([true, 'Missing on the map: airspace. Try again']);
});
