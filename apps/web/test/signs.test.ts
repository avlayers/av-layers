// @vitest-environment happy-dom
/** The sign over the map: nothing that is missing, late or old goes without one. */
import { afterEach, describe, expect, it } from 'vitest';
import { blank, LOADING, mapReading, ready, type Feed, type Reading, type Run } from '@av/feed';
import { frame } from '../src/core/size.ts';
import { connect } from '../src/core/world.ts';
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
/** Only some layers of the map answer like this. */
const layersAre = (ids: readonly string[], answer: Reading<never>): Partial<Feed> => ({
  field: (id, ...how) => (ids.includes(id) ? answer : feed.field(id, ...how))
});
/** The same week out of a run that is different in some way. */
const runIs = (own: Partial<Run>, rest?: Reading<never>): Partial<Feed> => ({
  week(...how) {
    const week = mapReading(feed.week(...how), ({ at, run }) => ({
      at,
      run: (ms: number) => ({ ...run(ms)!, ...own })
    }));
    return week.state === 'ready' && rest ? ready(week.value, rest) : week;
  }
});

describe('the sign over the map', () => {
  it('is not there while all is well', async () => {
    await phone.walk(['over:airspace', 'layer:climb']);
    expect([sign(), isLoading()]).toEqual([null, false]);
  });
  it('names whatever is switched on and did not come', async () => {
    await phone.walk(['over:airspace', 'over:cloud']);
    await change({ airspace: () => blank('failed'), ...layersAre(['storm', 'cover'], blank('failed')) });
    expect(sign()).toBe('Not on the map: rain, cloud, airspace. Try again');
    await phone.go('over:cloud');
    expect(sign()).toBe('Not on the map: rain, airspace. Try again');
  });
  it('shows that a layer is on its way, on the map and in the key', async () => {
    await phone.walk(['layer:climb']);
    await change(layersAre(['climb'], LOADING));
    expect([isLoading(), root.querySelector('.key')?.hasAttribute('data-wait')]).toEqual([true, true]);
  });
  it('says from when the forecast is, with the day unless it is from today', async () => {
    await phone.walk([]);
    const YESTERDAY = Date.UTC(2026, 7, 12, 12);
    await change({ ...runIs({ late: true, cycle: YESTERDAY }) });
    expect(root.querySelector('.signal')?.textContent).toBe('Wed 14:00');
    expect(sign()).toBe('The next forecast is late. This one is from Wed 14:00. Try again');
    await change({ ...runIs({ cycle: Date.UTC(2026, 7, 13, 6) }), online: false });
    expect(sign()).toBe('No signal. This forecast is from 08:00. Try again');
  });
  it('names the forecast that stands in for a finer one', async () => {
    await phone.walk([]);
    await change(runIs({ name: 'GFS' }, blank('failed')));
    expect(root.querySelector('.signal')?.textContent).toBe('GFS');
    await change({ week: () => blank('failed') });
    expect(sign()).toBe('The forecast did not load. Try again');
  });
});
it('is the same on a big screen', async () => {
  Object.assign(frame, { w: 1400, h: 900 });
  await phone.walk(['over:airspace']);
  await change({ airspace: () => blank('failed') });
  expect([root.querySelector('.wide') !== null, sign()]).toEqual([true, 'Not on the map: airspace. Try again']);
});
