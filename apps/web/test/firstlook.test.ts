// @vitest-environment happy-dom
/** Everything else waits for the first look: the launch of a link with its verdict, then the launches in view with theirs. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blank, LOADING, mapReading, ready, type Feed } from '@av/feed';
import { bareSpot, type Box } from '@av/pilot';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { launchesInView } from '../src/map/launches.ts';
import { requestPlace } from '../src/places/open.ts';
import { firstLook } from '../src/shell/firstlook.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed } = phone;
afterEach(() => {
  connect(feed);
});
/** Starts to wait with this feed on the map of the Stubai valley. */
async function begin(source: Feed): Promise<{ readonly isDone: () => boolean }> {
  await phone.walk([]);
  S.map.layer = 'call';
  connect(source);
  await phone.settle();
  let isDone = false;
  void firstLook(false).then(() => {
    isDone = true;
  });
  await phone.settle();
  return { isDone: () => isDone };
}
const unjudged = changed(feed, { week: () => LOADING, launchHours: () => LOADING });

it('is complete when every launch in view has a verdict', async () => {
  const look = await begin(unjudged);
  expect(look.isDone()).toBe(false);
  connect(feed);
  await phone.settle();
  expect(look.isDone()).toBe(true);
});
it('waits for the list of launches', async () => {
  expect((await begin(changed(feed, { launches: () => LOADING }))).isDone()).toBe(false);
});
it('is complete where there are no launches, or no list of them', async () => {
  expect((await begin(changed(feed, { launches: () => ready([]) }))).isDone()).toBe(true);
  expect((await begin(changed(feed, { launches: () => blank('failed') }))).isDone()).toBe(true);
});
it('ends after 5 s without a verdict', async () => {
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const look = await begin(unjudged);
  const [end] = timers.mock.calls.find(([, ms]) => ms === 5000)!;
  expect(look.isDone()).toBe(false);
  (end as () => void)();
  await phone.settle();
  expect(look.isDone()).toBe(true);
});

describe('the launch of a link', () => {
  const ELFER = { lat: 47.0986, lon: 11.3243 };
  /** Opens the app with a link to a launch. Returns the data that were requested. */
  async function follow(source: Feed) {
    await phone.walk([]);
    const asked = new Set<string>();
    const doors = ['launches', 'launchHours', 'field', 'week'] as const;
    const watched = Object.fromEntries(
      doors.map(door => [
        door,
        (...how: readonly unknown[]) => {
          const isWide = door === 'launches' && (how[0] as Box)[2] - (how[0] as Box)[0] > 10;
          if (door !== 'launches' || isWide) asked.add(door);
          return (source[door] as (...own: readonly unknown[]) => unknown)(...how);
        }
      ])
    );
    let isDone = false;
    void firstLook(true).then(() => {
      isDone = true;
    });
    connect(changed(source, watched as Partial<Feed>));
    requestPlace(ELFER);
    await phone.settle();
    return { asked, isDone: () => isDone };
  }
  it('gets its forecast at once, and the data for the map only after its verdict', async () => {
    const { asked, isDone } = await follow(changed(feed, { week: () => LOADING }));
    expect([S.site?.id, S.requested]).toEqual(['elfer', null]);
    expect([[...asked], isDone()]).toEqual([['week'], false]);
    connect(feed);
    await phone.settle();
    expect(launchesInView().length).toBeGreaterThan(3);
    expect(isDone()).toBe(true);
  });
  it('gets it also before its height is known', async () => {
    const { asked } = await follow(changed(feed, { launches: () => LOADING, spot: () => LOADING }));
    expect([S.site, S.requested]).toEqual([null, ELFER]);
    expect([...asked]).toEqual(['week']);
  });
  it('does not hold back the map if it, or only its ground, cannot be loaded', async () => {
    const bare: Feed['launches'] = view => mapReading(feed.launches(view), launches => launches.map(bareSpot));
    for (const launches of [() => blank('failed'), bare]) {
      const { asked } = await follow(changed(feed, { launches, spot: () => blank('failed') }));
      await phone.settle();
      expect(asked.has('field')).toBe(true);
    }
  });
});
