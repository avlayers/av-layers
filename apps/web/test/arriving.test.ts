// @vitest-environment happy-dom
/** Places that come from outside, a link, a search or the phone's memory: each opens as what it is, whenever the feed gets to know it. */
import { afterEach, describe, expect, it } from 'vitest';
import { blank, LOADING, mapReading, ready, type Feed, type Reading } from '@av/feed';
import { bareSpot, xy, type Spot } from '@av/pilot';
import { nowT } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { readLink } from '../src/core/link/index.ts';
import { S } from '../src/core/state.ts';
import { follow } from '../src/places/follow.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});
await phone.walk(['open:elfer']);
const elfer = S.site!;
/** A second launch 30 steps to the north, for the wind from behind. */
const twin: Spot = {
  ...elfer,
  id: 'twin',
  name: 'Elfer north',
  lat: elfer.lat + 0.0003,
  at: xy(elfer.lat + 0.0003, elfer.lon),
  sectors: [0, 0, 0, 0, 1, 2, 1, 0]
};
const launchesAre = (launches: Reading<readonly Spot[]>): void => {
  const withThem: Feed['launches'] = view =>
    launches.state === 'ready' ? mapReading(feed.launches(view), all => [...launches.value, ...all]) : launches;
  connect(changed(feed, { launches: withThem }));
};
const linkTo = ({ lat, lon }: Spot): string => `?site=${lat.toFixed(5)},${lon.toFixed(5)}`;

describe('a place out of a link', () => {
  it('is the launch it names, not the one beside it', async () => {
    launchesAre(ready([elfer, twin]));
    for (const spot of [twin, elfer]) {
      await phone.walk([]);
      follow(readLink(linkTo(spot)));
      await phone.settle();
      expect(S.site).toMatchObject({ id: spot.id, sectors: spot.sectors });
    }
  });
  it('waits for the launches around it, and is bare ground only until they are known', async () => {
    await phone.walk([]);
    launchesAre(LOADING);
    follow(readLink(linkTo(elfer)));
    await phone.settle();
    expect(S.site).toBeNull();
    launchesAre(blank('failed'));
    await phone.settle();
    expect(S.site?.kind).toBe('pin');
    launchesAre(ready([elfer]));
    await phone.settle();
    expect(S.site?.id).toBe('elfer');
  });
  it('takes no screen away when it comes late', async () => {
    await phone.walk([]);
    launchesAre(LOADING);
    follow(readLink(linkTo(elfer)));
    await phone.go('board');
    launchesAre(ready([elfer]));
    await phone.settle();
    expect([S.pane, S.site]).toEqual(['board', null]);

    await phone.walk([]);
    launchesAre(LOADING);
    follow(readLink(linkTo(elfer)));
    await phone.go('show:guide');
    launchesAre(ready([elfer]));
    await phone.settle();
    expect([S.full, S.pane, S.site?.id]).toEqual(['guide', 'launch', 'elfer']);
  });
});
describe('a saved place', () => {
  const kept = (own: Pick<Spot, 'lat' | 'lon' | 'kind'>): Spot =>
    bareSpot({ id: `${own.lat},${own.lon}`, name: 'Mine', area: '', ...own });
  it('stays where it was saved, and what it was saved as', async () => {
    await phone.walk([]);
    launchesAre(ready([twin]));
    /* a launch that has left the list, a place of his own on a launch, and one a few steps beside another */
    const [gone, pin, beside] = [
      kept({ lat: elfer.lat + 0.01, lon: elfer.lon, kind: 'launch' }),
      kept({ lat: twin.lat, lon: twin.lon, kind: 'pin' }),
      kept({ lat: elfer.lat + 0.0002, lon: elfer.lon, kind: 'launch' })
    ];
    S.saved = [gone!, pin!, beside!];
    await phone.settle();
    expect(S.saved.map(({ id, lat, kind, name }) => ({ id, lat, kind, name }))).toEqual(
      [gone, pin, beside].map(({ id, lat, kind }) => ({ id, lat, kind, name: 'Mine' }))
    );
    expect(S.saved.every(({ sectors }) => sectors.length === 8)).toBe(true);
    expect([S.saved[1]!.sectors, S.saved[2]!.sectors]).toEqual([twin.sectors, expect.not.arrayContaining([undefined])]);
  });
});
it('a link to a day that cannot be shown opens today, and says why', async () => {
  await phone.walk([]);
  S.t = Math.floor(nowT());
  follow(readLink(`${linkTo(elfer)}&t=2026-08-10T12:00Z`));
  await phone.settle();
  expect([S.t, phone.said.map(({ text }) => text)]).toEqual([Math.floor(nowT()), ['Mon 10 is over']]);
  follow(readLink(`${linkTo(elfer)}&t=2026-08-10T12:00Z&sent=2026-08-09T18:00Z&by=student`));
  await phone.settle();
  expect(root.querySelector('.guest .driver-note')?.textContent).toBe('Mon 10 is over. Showing today');
  await phone.walk([]);
  follow(readLink(`${linkTo(elfer)}&t=2026-08-20T10:00Z`));
  await phone.settle();
  expect([S.t, phone.said.map(({ text }) => text)]).toEqual([13, ['Thu 20 is not in the forecast yet']]);
});
