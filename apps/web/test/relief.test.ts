// @vitest-environment happy-dom
/** The view from the side: a ride and how it ends, what happens without ground, and on the way out. */
import { expect, it } from 'vitest';
import { blank, LOADING, ready } from '@av/feed';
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
    expect(S.relief).toBe(false);
  });

it('lets the hours go by along a route, and leaves its start where it was set', async () => {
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
it('ends the ride when its route closes', async () => {
  await open('route', 'route-load:stubai');
  const { t } = S;
  await phone.go('ride');
  await eventually(() => {
    expect(shownT()).toBeGreaterThan(t);
  });
  await phone.go('close');
  expect([S.pane, shownT()]).toEqual([null, t]);
});
it('turns the needle of the compass with the picture', async () => {
  await open('open:elfer');
  const needle = (): number =>
    Number(/rotate\((-?\d+)/.exec(root.querySelector('[data-act=north] g')!.getAttribute('transform')!)![1]);
  const before = needle();
  finger(relief()!).down(100, 300).to(200, 300).up();
  await eventually(() => {
    expect(needle() - before).toBeCloseTo((-100 * 0.006 * 180) / Math.PI, -1);
  });
});
it('takes the marks of the flat map out of reach while it covers them', async () => {
  await open('open:elfer');
  const { marks } = mapStage()!;
  expect(marks.inert).toBe(true);
  await phone.go('relief');
  await closed();
  expect(marks.inert).toBe(false);
});
it('completes its ground when missing heights arrive', async () => {
  const pins = (): string =>
    [...root.querySelectorAll('.relief .mark-pin')].map(pin => pin.getAttribute('style')).join();
  connect(changed(phone.feed, { relief: () => ready({ at: () => null }) }));
  /* without the flight of the camera only the ground can move the marks */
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
it('leaves the map its fingers until there is a picture, and says when there will be none', async () => {
  connect(changed(phone.feed, { relief: () => LOADING }));
  await phone.walk(['open:elfer', 'relief']);
  expect([S.relief, isLive(), relief()!.hasAttribute('data-waits')]).toEqual([true, false, true]);
  connect(changed(phone.feed, { relief: () => blank('failed') }));
  await phone.settle();
  expect([S.relief, phone.said.map(({ done }) => done)]).toEqual([false, [false]]);
  connect(phone.feed);
});
it.each(['a finger', 'closing the launch'])('returns to the map, whatever %s does meanwhile', async what => {
  await open('open:elfer');
  await phone.go('relief');
  expect(isLive()).toBe(false);
  if (what === 'a finger') finger(relief()!).down(195, 300).to(230, 300).up();
  else await phone.go('close');
  await closed();
});
it('leaves the map where it is when it closes before its first frame', async () => {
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
