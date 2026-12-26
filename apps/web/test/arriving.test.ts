// @vitest-environment happy-dom
/** Places from a link, a search or the storage, before and after the feed has loaded. */
import { afterEach, describe, expect, it } from 'vitest';
import { blank, LOADING, mapReading, ready, type Feed, type Reading } from '@av/feed';
import { bareSpot, encodePoints, isBare, kmh, WINGS, xy, type Spot } from '@av/pilot';
import { nowT } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { readLink } from '../src/core/link/index.ts';
import { glideWing, S } from '../src/core/state.ts';
import { follow, tellMissed } from '../src/places/follow.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});
await phone.walk(['open:elfer']);
const elfer = S.site!;
/** A second launch 30 steps to the north, with wind from behind. */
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

describe('a place from a link', () => {
  it('is the launch at exactly this position', async () => {
    launchesAre(ready([elfer, twin]));
    for (const spot of [twin, elfer]) {
      await phone.walk([]);
      follow(readLink(linkTo(spot)));
      await phone.settle();
      expect(S.site).toMatchObject({ id: spot.id, sectors: spot.sectors });
    }
  });
  it('waits for the launches around it before it counts as any other place', async () => {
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
  it('does not close another pane when it has loaded', async () => {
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
describe('the settings of a link', () => {
  /** A hang glider in still air, and a route with a ground speed of 60 km/h. */
  const GLIDE = '?glide=47.09860,11.32430&glideMode=still&glidePolar=13,48,20,0.4,90';
  const ROUTE = `?route=${encodePoints([elfer.at, twin.at, xy(47.15, 11.4)])}&routeSpeed=60&routeMode=ground`;
  const open = async (link: string): Promise<void> => {
    await phone.walk([]);
    follow(readLink(link));
    await phone.settle();
  };
  const glideOf = ({ glide }: typeof S) => ({ ...glideWing(S), still: glide.still, goalHeight: glide.goalHeight });
  it('are used by its glide only', async () => {
    await phone.walk(['open:elfer', 'glide']);
    const own = glideOf(S);
    await open(GLIDE);
    expect(glideOf(S)).toEqual({ ratio: 13, speed: expect.closeTo(kmh(48)), sink: 0.4, still: true, goalHeight: 90 });
    await phone.go('wing:school');
    expect([glideWing(S).ratio, S.wing.ratio]).toEqual([WINGS.school.ratio, own.ratio]);
    await phone.go('leave', 'open:elfer', 'glide');
    expect(glideOf(S)).toEqual(own);
    await phone.go('wing:hang');
    expect(S.wing).toEqual(WINGS.hang);
  });
  it('are used by its route only', async () => {
    const speedNow = () => [S.route.speed, S.route.overGround];
    await phone.walk([]);
    const own = speedNow();
    await open(ROUTE);
    expect(speedNow()).toEqual([expect.closeTo(kmh(60)), true]);
    await phone.go('close', 'route');
    expect(speedNow()).toEqual([expect.closeTo(kmh(60)), true]);
    await phone.go('route-load:stubai');
    expect(speedNow()).toEqual(own);
  });
});

describe('a saved place', () => {
  const kept = (own: Pick<Spot, 'lat' | 'lon' | 'kind'>): Spot =>
    bareSpot({ id: `${own.lat},${own.lon}`, name: 'Mine', area: '', ...own });
  it('is completed for a list, and keeps its position, name and kind', async () => {
    await phone.walk([]);
    launchesAre(ready([twin]));
    /* a launch that is no longer listed, a place at a launch, and one a few steps beside another */
    const [gone, pin, beside] = [
      kept({ lat: elfer.lat + 0.01, lon: elfer.lon, kind: 'launch' }),
      kept({ lat: twin.lat, lon: twin.lon, kind: 'pin' }),
      kept({ lat: elfer.lat + 0.0002, lon: elfer.lon, kind: 'launch' })
    ];
    S.saved = [gone!, pin!, beside!];
    await phone.settle();
    expect(S.saved.every(isBare)).toBe(true);
    await phone.go('board');
    expect(S.saved.map(({ id, lat, kind, name }) => ({ id, lat, kind, name }))).toEqual(
      [gone, pin, beside].map(({ id, lat, kind }) => ({ id, lat, kind, name: 'Mine' }))
    );
    expect(S.saved.every(({ sectors }) => sectors.length === 8)).toBe(true);
    expect([S.saved[1]!.sectors, S.saved[2]!.sectors]).toEqual([twin.sectors, expect.not.arrayContaining([undefined])]);
  });
});
it('a link to a day that is not available opens today and says why', async () => {
  await phone.walk([]);
  S.t = Math.floor(nowT());
  follow(readLink(`${linkTo(elfer)}&t=2026-08-10T12:00Z`));
  tellMissed();
  await phone.settle();
  expect([S.t, phone.said.map(({ text }) => text)]).toEqual([Math.floor(nowT()), ['Mon 10 is over']]);
  follow(readLink(`${linkTo(elfer)}&t=2026-08-10T12:00Z&sent=2026-08-09T18:00Z&by=student`));
  await phone.settle();
  expect(root.querySelector('.guest .driver-note')?.textContent).toBe('Mon 10 is over. Showing today');
  await phone.walk([]);
  follow(readLink(`${linkTo(elfer)}&t=2026-08-20T10:00Z`));
  tellMissed();
  await phone.settle();
  expect([S.t, phone.said.map(({ text }) => text)]).toEqual([13, ['Thu 20 is not in the forecast yet']]);
});
