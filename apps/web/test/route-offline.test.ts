/** Keeping the planned route offline from its Export page, in the key that v1 reads, over the live engine and this app's host. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LOADING, ready, type Areas } from '@av/feed';
import { decodeRoute, encodeRoute } from '@av/client/route/model';
import type { PackStatus } from '@av/packs/status';
import { encodePoints, latLon, xy, type Pos } from '@av/pilot';
import { ROUTE_OFFLINE_KEY } from '@av/versions';
import { createLiveAreas } from '../../../packages/feed/src/live/areas/index.ts';
import { idle, NOW, session, V1 } from '../../../packages/feed/test/areas.ts';
import { addPoint, pull, settle } from '../src/route/commands.ts';
import { host } from '../src/shell/offline.ts';
import { changed, find, go, has, nameOf, open, setLine, textOf, use } from './app.ts';

const A: Pos = xy(47.26, 11.39);
const B: Pos = xy(47.3, 11.5);
const C: Pos = xy(47.22, 11.6);
const SWITCH = '.route-offline [role=switch]';
const isOn = (): boolean => find(SWITCH).getAttribute('aria-checked') === 'true';
const kept = (): string | null => localStorage.getItem(ROUTE_OFFLINE_KEY);
let engine: ReturnType<typeof createLiveAreas>;
let calls: ReturnType<typeof session>['calls'];
let change: ReturnType<typeof session>['change'];
/** The live areas over v1's packs, read through `read`. */
function start(read = (areas: Areas) => areas, online = true) {
  const fake = session();
  calls = fake.calls;
  change = fake.change;
  engine = createLiveAreas({
    api: 'https://api.test',
    airspaceTag: '',
    host: { ...host, serving: () => true },
    foreground: () => false,
    isOnline: () => true,
    onChange: () => {},
    shown: new Promise(() => {}),
    now: () => NOW,
    packs: fake.packs
  });
  use(changed({ savesAreas: true, online, areas: () => ready(read(engine.read())) }));
}
beforeEach(() => start());
afterEach(async () => {
  engine.dispose();
  localStorage.removeItem(ROUTE_OFFLINE_KEY);
  await go('shut');
});

it('keeps the route offline and downloads only its area at once, and drops it', async () => {
  await open('route', setLine(A, B, C), 'route-page:send');
  expect([isOn(), kept()]).toEqual([false, null]);
  await go('route-offline');
  const saved = host.saved();
  expect([isOn(), kept(), saved.route?.length, calls.sync.mock.calls.at(-1)]).toEqual([
    true,
    encodePoints([A, B, C]),
    3,
    [saved, true, 'route']
  ]);
  await go('route-offline');
  expect([isOn(), kept(), calls.retitle.mock.calls.at(-1)]).toEqual([false, null, [{ ...saved, route: null }]]);
});
it('reads a route that v1 kept as kept, and gives its areas the route as v1 reads it', async () => {
  const v1 = encodeRoute([A, B, C].map(latLon));
  localStorage.setItem(ROUTE_OFFLINE_KEY, v1);
  await open('route', setLine(A, B, C), 'route-page:send');
  expect([isOn(), host.saved().route]).toEqual([true, decodeRoute(v1)]);
});
it.each([
  ['full', undefined, '', 'downloaded', null],
  ['capped', { held: 2, total: 3 }, '2/3 d', 'downloaded, 2 of 3 days', 'Route 2 d'],
  ['empty', { held: 0, total: 3 }, '0/3 d', '0 of 3 days', 'No route'],
  ['elapsed', { held: 1, total: 3, throughMs: NOW }, '0/3 d', '0 of 3 days', 'No route']
] as const)('shows the %s route horizon in Export and Offline areas', async (_, routeDays, text, said, label) => {
  const route = V1[1]!;
  const line = [A, B, C].map(latLon);
  localStorage.setItem(ROUTE_OFFLINE_KEY, encodeRoute(line));
  change({ ...idle, packs: [{ ...route, line, points: line, builds: [{ ...route.builds[0]!, routeDays }] }] });
  await open('route', setLine(A, B, C), 'route-page:send');
  expect([textOf('.route-offline small'), nameOf(SWITCH)]).toEqual([text, `Keep offline, ${said}`]);
  expect(has('.route-offline small svg')).toBe(label !== 'No route');
  expect(has('[data-act="area-refresh:route"]')).toBe(false);
  await open('show:offline');
  expect(textOf('.line:has([data-act="area-refresh:route"]) small span')).toBe(label ?? '3 Windgrams');
});
/** The route's area in another state. */
const routeIs =
  (to: { readonly status: PackStatus; readonly progress?: number }) =>
  (areas: Areas): Areas => ({
    ...areas,
    list: areas.list.map(area =>
      area.follows === 'route' ? { ...area, extent: { line: [A, B, C] }, progress: null, ...to } : area
    )
  });
it.each([
  ['downloading', { status: 'active', progress: 0.42 }, '42%', false],
  ['stopped', { status: 'stopped' }, 'Stopped', true]
] as const)('shows a kept route %s', async (_, to, text, retry) => {
  start(routeIs(to));
  localStorage.setItem(ROUTE_OFFLINE_KEY, encodePoints([A, B, C]));
  await open('route', setLine(A, B, C), 'route-page:send');
  expect([textOf('.route-offline small'), has('[data-act="area-refresh:route"]')]).toEqual([text, retry]);
});
it('retries a stopped route only with a link', async () => {
  start(routeIs({ status: 'stopped' }), false);
  localStorage.setItem(ROUTE_OFFLINE_KEY, encodePoints([A, B, C]));
  await open('route', setLine(A, B, C), 'route-page:send');
  expect([textOf('.route-offline small'), has('[data-act="area-refresh:route"]')]).toEqual(['Stopped', false]);
});
it("shows no state of an area that still follows another line, as the fake's route area does", async () => {
  localStorage.setItem(ROUTE_OFFLINE_KEY, encodePoints([A, B, C]));
  await open('route', setLine(A, B, C), 'route-page:send');
  expect([isOn(), has('.route-offline small')]).toEqual([true, false]);
});
it('keeps no route past one area, and leaves the kept one', async () => {
  await open(
    'route',
    setLine(A, B, C),
    'route-page:send',
    'route-offline',
    setLine(A, xy(49.5, 14)),
    'route-page:send'
  );
  await go('route-offline');
  expect([textOf('.route-offline small'), isOn(), kept()]).toEqual(['Too wide', false, encodePoints([A, B, C])]);
});
it("follows the pilot's edits of the kept route and their undo, and stays with a replaced or cleared route", async () => {
  await open('route', setLine(A, B, C), 'route-page:send', 'route-offline');
  await go('route-turn');
  expect(kept()).toBe(encodePoints([C, B, A]));
  await go('route-undo');
  expect(kept()).toBe(encodePoints([A, B, C]));
  await go(setLine(B, C));
  expect(kept()).toBe(encodePoints([A, B, C]));
  await go('route-clear');
  expect(kept()).toBe(encodePoints([A, B, C]));
});
it('drops the kept route with an edit past one area', async () => {
  await open('route', setLine(A, B, C), 'route-page:send', 'route-offline');
  addPoint(xy(49.5, 14));
  await go();
  expect(kept()).toBe(null);
});
it("passes each edit of the kept route to its area, a drag's on its release, without the switch's download, and leaves another tab's to that tab", async () => {
  await open('route', setLine(A, B, C), 'route-page:send', 'route-offline');
  const passes = (): number => calls.sync.mock.calls.length + calls.retitle.mock.calls.length;
  const explicit = (): number => calls.sync.mock.calls.filter(call => call.includes(true)).length;
  const before = [passes(), explicit()] as const;
  await go('route-turn');
  pull([C, B, xy(47.25, 11.4)]);
  pull([C, B, xy(47.24, 11.41)]);
  expect([passes() - before[0], kept()]).toEqual([1, encodePoints([C, B, A])]);
  settle([C, B, xy(47.24, 11.41)]);
  expect([passes() - before[0], kept()]).toEqual([2, encodePoints([C, B, xy(47.24, 11.41)])]);
  localStorage.setItem(ROUTE_OFFLINE_KEY, encodePoints([A, C]));
  dispatchEvent(new StorageEvent('storage', { key: ROUTE_OFFLINE_KEY }));
  await go();
  expect([passes() - before[0], explicit() - before[1]]).toEqual([2, 0]);
});
it('reads no areas for the edits of a route not kept', async () => {
  const read = vi.fn(() => ready(engine.read()));
  use(changed({ savesAreas: true, areas: read }));
  await open('route', setLine(A, B, C), 'route-turn', 'route-undo');
  expect(read).not.toHaveBeenCalled();
});
it('follows an edit while the areas load', async () => {
  await open('route', setLine(A, B, C), 'route-page:send', 'route-offline');
  use(changed({ savesAreas: true, areas: () => LOADING }));
  await go('route-turn');
  expect(kept()).toBe(encodePoints([C, B, A]));
});
