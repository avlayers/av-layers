// @vitest-environment happy-dom
/** Lists load only the forecasts of the rows in view. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { blank, ready, unserved, type Feed, type Found } from '@av/feed';
import { bareSpot, xy, type Pos, type Spot } from '@av/pilot';
import { NO_DATA } from '@av/sky';
import { connect } from '../src/core/feed.ts';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
await phone.walk(['open:elfer']);
const elfer = S.site!;

const weeks = vi.fn<Feed['week']>((...how) => feed.week(...how));
const along = vi.fn<Feed['along']>((...how) => feed.along(...how));
const hoursAt = vi.fn<Feed['hoursAt']>((...how) => feed.hoursAt(...how));
const noWeeks: Feed['launchWeeks'] = () => unserved('launch-weeks');
beforeEach(() => {
  for (const mock of [weeks, along, hoursAt]) mock.mockClear();
});
const { w, h } = frame;
afterEach(() => {
  connect(feed);
  Object.assign(frame, { w, h });
});
const { get: usualHeight } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')!;
/** Gives lists a height, px. Everything else is as tall as the screen. */
function tall(high: number): void {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.matches('[data-scroll]') ? high : (usualHeight!.call(this) as number);
    }
  });
}
async function scrollTo(list: HTMLElement, top: number): Promise<void> {
  list.scrollTop = top;
  list.dispatchEvent(new Event('scroll'));
  await phone.settle();
}
/** Launches side by side, too far from any listed one to be the same. */
const copies = (count: number): readonly Spot[] =>
  Array.from({ length: count }, (_, i) => {
    const lat = elfer.lat + 0.0005 + i * 0.001;
    return { ...elfer, id: `copy-${i}`, name: `Copy ${i}`, lat, at: xy(lat, elfer.lon) };
  });
/** Places whose forecast was requested. */
const places = (): ReadonlySet<number> => new Set(weeks.mock.calls.map(([{ lat }]) => lat));
const loaded = (): number => S.saved.filter(({ lat }) => places().has(lat)).length;

it('loads the forecasts of saved launches when their rows are scrolled into view', async () => {
  tall(300);
  await phone.walk([]);
  connect(changed(feed, { week: weeks, hoursAt }));
  S.saved = copies(20);
  await phone.go('board', 'list:saved');
  expect([root.querySelectorAll('.board-row').length, loaded()]).toEqual([20, 8]);
  /* the order is from map data */
  expect(hoursAt.mock.calls.map(([spots]) => spots.length)).toContain(20);
  await scrollTo(root.querySelector<HTMLElement>('.board-list')!, 360);
  expect(loaded()).toBe(15);
});
it('lists every saved launch, and loads all rows that fit on a tall screen', async () => {
  tall(1900);
  await phone.walk([]);
  connect(changed(feed, { week: weeks }));
  S.saved = copies(30);
  await phone.go('board', 'list:saved');
  expect([root.querySelectorAll('.board-row').length, loaded()]).toEqual([30, 30]);
  Object.assign(frame, { w: 1280, h: 800 });
  await phone.walk([]);
  S.saved = copies(30);
  await phone.settle();
  expect(root.querySelectorAll('.wide-list .board-week > [aria-label^=Copy]')).toHaveLength(30);
});
it('tells how many launches on the map are not in the list', async () => {
  tall(300);
  await phone.walk([]);
  connect(changed(feed, { launches: () => ready(copies(30)) }));
  await phone.go('board', 'list:view');
  expect(root.querySelectorAll('.board-row').length).toBe(24);
  expect(root.querySelector('.board-list')?.lastElementChild?.textContent).toMatch(/^\+6 /);
});
it('loads the forecasts of launches on the map whose rows are in view', async () => {
  tall(300);
  await phone.walk([]);
  connect(changed(feed, { week: weeks, hoursAt: () => unserved('map-days'), launchWeeks: noWeeks }));
  await phone.go('list:view', 'board', 'day:4');
  const known = '.board-row .mark:not([data-verdict=unknown])';
  expect([root.querySelectorAll('.board-row').length, root.querySelectorAll(known).length]).toEqual([12, 8]);
});
it('shows the week of every launch on a wide screen, without a server file for all launches', async () => {
  tall(1900);
  Object.assign(frame, { w: 1280, h: 800 });
  await phone.walk([]);
  S.saved = [];
  connect(changed(feed, { launchWeeks: noWeeks }));
  await phone.settle();
  const days = [...root.querySelectorAll('.wide-list .seven button')].map(day => day.getAttribute('aria-label')!);
  expect(days.length).toBeGreaterThan(50);
  expect(days.filter(day => day.endsWith(NO_DATA))).toEqual([]);
});
it('checks saved routes from map data when their rows are in view', async () => {
  tall(300);
  await phone.walk([]);
  connect(changed(feed, { along }));
  const [one] = S.routes;
  const moved = (by: number) => one!.points.map(([x, y]) => [x + by, y] as const);
  S.routes = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, name: `Route ${i}`, points: moved(i) }));
  await phone.go('route', 'route-page:saved');
  const marks = (query = ''): number => root.querySelectorAll(`.route-row .mark${query}`).length;
  const waiting = '[data-verdict=wait]';
  expect([marks(), marks(waiting)]).toEqual([20, 12]);
  /* the weather between the points that are read is not known */
  expect(marks(`[data-soft]:not(${waiting})`) + marks('[data-verdict=no]')).toBe(8);
  await scrollTo(root.querySelector<HTMLElement>('.rows')!, 1080);
  expect(marks(waiting)).toBe(0);
  expect(along).not.toHaveBeenCalled();
});
it('names a saved route after the launch or the place it starts at', async () => {
  await phone.walk([]);
  const { at } = elfer;
  const line = (from: Pos): string => `route-set:${from.join()};${at[0] + 90},${at[1] + 90}`;
  await phone.go(line(at), 'route-keep');
  await phone.go(line([at[0] + 40, at[1] - 30]), 'route-keep');
  const [other, own] = S.routes;
  expect(own!.name).toBe('Elfer');
  expect(other!.name).toMatch(/^[A-Z]/);
  expect(other!.name).not.toBe('Elfer');
});
it('assesses only nearby search results', async () => {
  await phone.walk([]);
  const results: readonly Found[] = [
    { kind: 'launch', name: elfer.name, area: '', place: elfer },
    { kind: 'launch', name: 'Far away', area: '', place: { lat: 45, lon: 6 } },
    { kind: 'town', name: 'Neustift', area: '', place: { lat: 47.11, lon: 11.31 } }
  ];
  connect(changed(feed, { hoursAt, find: () => ready(results) }));
  await phone.go('show:search');
  const asked = new Set(hoursAt.mock.calls.flatMap(([own]) => own.map(({ lat }) => lat)));
  expect(results.map(({ place }) => asked.has(place.lat))).toEqual([true, false, false]);
  const lines = [...root.querySelectorAll('.page .line')].map(line => line.querySelector('.mark') !== null);
  expect(lines).toEqual([true, false, false]);
});
it('lists the saved places before the launches around, each once', async () => {
  await phone.walk([]);
  const pin = bareSpot({ id: 'mine', name: 'My meadow', area: '', lat: 48.3, lon: 11.5, kind: 'pin' });
  S.saved = [pin, elfer];
  const names = (): string[] => [...root.querySelectorAll('.page .line b')].map(name => name.textContent);
  const around: readonly Found[] = [
    { kind: 'launch', name: 'Nearby', area: '', place: { lat: 47.12, lon: 11.32 } },
    { kind: 'launch', name: elfer.name, area: '', place: elfer }
  ];
  connect(changed(feed, { find: query => ready(query ? [around[0]!] : around) }));
  await phone.go('show:search');
  const first = elfer.name + elfer.area;
  expect(names()).toEqual([first, 'My meadow', 'Nearby']);
  await phone.go('search:near');
  expect(names()).toEqual(['Nearby']);
  connect(changed(feed, { find: () => blank('offline') }));
  await phone.go('search:');
  expect(names()).toEqual([first, 'My meadow']);
  expect(root.querySelector('.page [data-act=retry]')).not.toBeNull();
  await phone.go('go-first');
  expect([S.site?.id, S.full]).toEqual([elfer.id, null]);
});
