// @vitest-environment happy-dom
/** The 3D view: flights, missing terrain, and closing. */
import { describe, expect, it } from 'vitest';
import { blank, LOADING, ready } from '@av/feed';
import { distance, xy } from '@av/pilot';
import { shownT } from '../src/core/clockwork.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { finger } from './hand.ts';
import { changed, eventually, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { root } = phone;
const relief = (): HTMLElement | null => root.querySelector<HTMLElement>('.relief');
const isLive = (): boolean => relief()?.hasAttribute('data-live') ?? false;
/** Opens the 3D view and waits for its first frame. */
async function open(...acts: readonly string[]): Promise<void> {
  await phone.walk([...acts, 'relief']);
  await eventually(() => {
    expect(isLive()).toBe(true);
  });
  relief()!.getBoundingClientRect = () => new DOMRect(0, 0, 390, 500);
}
const closed = (): Promise<void> =>
  eventually(() => {
    expect(S.relief).toBeNull();
  });

it('moves the time along a route and keeps its start time', async () => {
  await open('route', 'route-load:stubai');
  const { t } = S;
  await phone.go('ride');
  await eventually(() => {
    expect(shownT()).toBeGreaterThan(t);
  });
  expect(S.t).toBe(t);
  finger(relief()!).down(195, 300).up();
  await new Promise(done => setTimeout(done, 320));
  expect([shownT(), S.t, S.pane, S.requested]).toEqual([t, t, 'route', null]);
  await phone.go('ride');
  await eventually(() => {
    expect(shownT()).toBeGreaterThan(t);
  });
  await phone.go('ride');
  expect(shownT()).toBe(t);
});
it('ends the flight when the route is closed', async () => {
  await open('route', 'route-load:stubai');
  const { t } = S;
  await phone.go('ride');
  await eventually(() => {
    expect(shownT()).toBeGreaterThan(t);
  });
  await phone.go('close');
  expect([S.pane, shownT()]).toEqual([null, t]);
});
it('disables the marks of the flat map below the 3D view', async () => {
  await open('open:elfer');
  const { marks } = mapStage()!;
  expect(marks.inert).toBe(true);
  await phone.go('relief');
  await closed();
  expect(marks.inert).toBe(false);
});
it('adds terrain that loads later', async () => {
  const pins = (): string =>
    [...root.querySelectorAll('.relief .mark-pin')].map(pin => pin.getAttribute('style')).join();
  connect(changed(phone.feed, { relief: () => ready({ at: () => null }) }));
  /* the camera is still, so only new terrain can move the marks */
  await phone.walk([]);
  S.still = true;
  await phone.go('open:elfer', 'relief');
  const flat = pins();
  await phone.settle();
  expect([flat === '', pins() === flat]).toEqual([false, true]);
  connect(phone.feed);
  await phone.settle();
  expect(pins()).not.toBe(flat);
});
it('leaves touches to the map until there is a picture, and reports a failure', async () => {
  connect(changed(phone.feed, { relief: () => LOADING }));
  await phone.walk(['open:elfer', 'relief']);
  expect([S.relief, isLive(), relief()!.hasAttribute('data-waits')]).toEqual(['open', false, true]);
  connect(changed(phone.feed, { relief: () => blank('failed') }));
  await phone.settle();
  expect([S.relief, phone.said.map(({ done }) => done)]).toEqual([null, [false]]);
  connect(phone.feed);
});
it.each(['a finger', 'closing the launch'])('returns to the map while %s', async what => {
  await open('open:elfer');
  await phone.go('relief');
  expect(isLive()).toBe(false);
  if (what === 'a finger') finger(relief()!).down(195, 300).to(230, 300).up();
  else await phone.go('close');
  await closed();
});
it('closes the pane when the back key is pressed again while the 3D view closes', async () => {
  await open('open:elfer');
  await phone.go('back');
  expect([S.relief, S.pane]).toEqual(['closing', 'launch']);
  await phone.go('back');
  expect(S.pane).toBeNull();
  await closed();
});
it('leaves the map in place if it closes before the first frame', async () => {
  await open('open:elfer');
  await phone.go('relief');
  await closed();
  await phone.walk([]);
  /* close enough that the edge of the land does not move the map */
  S.map.k = 4;
  await phone.settle();
  connect(changed(phone.feed, { relief: () => LOADING }));
  const { x, y } = S.map;
  await phone.go('relief', 'relief');
  await closed();
  expect([S.map.x, S.map.y]).toEqual([x, y]);
  connect(phone.feed);
});
/** Opens the 3D view at a launch, without the flights of the camera. */
async function openStill(): Promise<void> {
  await phone.walk(['open:elfer']);
  S.still = true;
  await phone.go('relief');
  expect(isLive()).toBe(true);
  relief()!.getBoundingClientRect = () => new DOMRect(0, 0, 390, 500);
}
it('turns the compass with the picture', async () => {
  await openStill();
  const needle = (): number =>
    Number(/rotate\((-?\d+)/.exec(root.querySelector('[data-act=north] g')!.getAttribute('transform')!)![1]);
  const before = needle();
  finger(relief()!).down(100, 300).to(200, 300).up();
  await phone.settle();
  expect(needle() - before).toBeCloseTo((-100 * 0.006 * 180) / Math.PI, -1);
});
const INNSBRUCK = xy(47.26, 11.39);
it.each([
  ['a route', ['route', 'route-load:stubai'], ['turn', 'note']],
  ['a glide', ['open:elfer', 'glide'], ['landing', 'goal']],
  ['a launch', ['open:elfer'], ['landing']],
  ['a place', [`here:${INNSBRUCK.join()}`], ['place']]
])('has the marks of the map for %s', async (_name, acts, kinds) => {
  const marks = (under: string): readonly string[] =>
    [...root.querySelectorAll(`${under} .mark-pin`)]
      .filter(pin => kinds.includes(pin.getAttribute('data-kind') ?? ''))
      .map(pin => pin.getAttribute('aria-label')!)
      .sort();
  await phone.walk(acts);
  S.still = true;
  const flat = marks('.map');
  await phone.go('relief');
  await phone.settle();
  const shown = marks('.relief');
  expect(shown.length).toBeGreaterThan(0);
  expect(flat).toEqual(expect.arrayContaining([...shown]));
});
describe('commands that move the map', () => {
  const press = async (key: string, shiftKey = false): Promise<void> => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }));
    await phone.settle();
  };
  it.each([
    ['my position', 'near', 'launch'],
    ['a town from the search', 'go-town:47.26,11.39,Innsbruck', 'board']
  ])('show %s in the 3D view', async (_name, act, pane) => {
    await openStill();
    S.me = { at: INNSBRUCK, ms: Date.now() };
    await phone.go(act);
    expect([S.pane, S.relief]).toEqual([pane, 'open']);
    /* the map keeps the place that the view looked at */
    S.map.x += 100;
    await phone.go('relief');
    await closed();
    expect(distance([S.map.x, S.map.y], INNSBRUCK)).toBeLessThan(200);
  });
  it('are keys that zoom and turn it, and that open the place in the middle', async () => {
    await openStill();
    const { k } = S.map;
    /** Distance of each launch from the middle of the picture, px. */
    const asides = (): ReadonlyMap<string, number> =>
      new Map(
        [...root.querySelectorAll<HTMLElement>('.relief .mark-pin')].map(pin => [
          pin.getAttribute('aria-label')!,
          Math.abs(Number.parseFloat(pin.style.getPropertyValue('--x')) - 195)
        ])
      );
    const turned = (): string => root.querySelector('[data-act=north] g')!.getAttribute('transform')!;
    const [far, north] = [asides(), turned()];
    await press('+');
    const nearer = [...asides()].filter(([name]) => (far.get(name) ?? 0) > 20);
    expect(nearer.length).toBeGreaterThan(0);
    expect(nearer.every(([name, aside]) => aside > far.get(name)!)).toBe(true);
    expect(S.map.k).toBe(k);
    await press('ArrowRight', true);
    expect(turned()).not.toBe(north);
    const { site } = S;
    await phone.go('close');
    await press('f');
    expect(S.site?.id).toBe(site!.id);
  });
});
