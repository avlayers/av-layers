// @vitest-environment happy-dom
/** Every change to the line of a route, and undo. */
import { expect, it, vi } from 'vitest';
import type { Feed } from '@av/feed';
import type { Pos } from '@av/pilot';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { finger } from './hand.ts';
import { changed, eventually, openPhone, quietly } from './phone.ts';
import { SCREENS } from './screens.ts';

quietly();
const phone = await openPhone();
const { root, feed } = phone;
const map = (): HTMLElement => root.querySelector<HTMLElement>('[data-map]')!;
map().getBoundingClientRect = () => new DOMRect(0, 0, 390, 844);
const mark = (id: string): HTMLElement => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
const line = (): readonly Pos[] => S.route.points;
const [A, B, C]: readonly Pos[] = [
  [195_900, 128_900],
  [195_960, 128_840],
  [196_040, 128_930]
];
const drawn = ['route', ...[A, B, C].map(at => `tap:${at.join()}`)];

it('undoes every change, one at a time', async () => {
  await phone.walk(drawn);
  expect(line()).toEqual([A, B, C]);
  await phone.go('route-loop', 'route-turn', 'route-bend:0');
  expect(line()).toHaveLength(5);
  await phone.go('route-clear', 'route-load:stubai');
  expect(S.route.name).not.toBe('');
  const kept = S.routes;
  await phone.go('route-forget:stubai');
  expect(S.routes).toHaveLength(kept.length - 1);
  await phone.go('route-undo');
  expect(S.routes.map(({ id }) => id)).toContain('stubai');
  await phone.go('route-undo', 'route-undo', 'route-undo', 'route-undo', 'route-undo');
  expect(line()).toEqual([A, B, C]);
  await phone.go('route-undo', 'route-undo', 'route-undo', 'route-undo');
  expect(line()).toEqual([]);
});
it('stores no step without a change', async () => {
  await phone.walk(drawn);
  await phone.go('route-loop');
  const { history } = S.route;
  await phone.go('route-loop', 'route-loop', `tap:${A.join()}`);
  expect(S.route.history).toHaveLength(history.length);
  expect(line()).toEqual([A, B, C, A]);
});
it('limits the number of turnpoints and reports it', async () => {
  const at = (i: number): Pos => [195_800 + (i % 6) * 40, 128_700 + Math.floor(i / 6) * 40];
  const max = Array.from({ length: 30 }, (_, i) => at(i).join());
  await phone.walk([`route-set:${max.slice(0, 29).join(';')}`]);
  await phone.go(`tap:${max[29]}`);
  expect([line().length, phone.said]).toEqual([30, []]);
  await phone.go(`tap:${at(30).join()}`);
  expect(line()).toHaveLength(30);
  expect(phone.said).toMatchObject([{ icon: 'route', done: false }]);
});
it('selects a launch by its position, by touch and with the keyboard', async () => {
  await phone.walk(['open:elfer']);
  const { at } = S.site!;
  const ways = [
    (pin: HTMLElement): void => finger(pin).down(3, 5).up(),
    (pin: HTMLElement): void => void pin.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
  ];
  for (const press of ways) {
    await phone.walk(['route']);
    press(mark('elfer'));
    await phone.settle();
    expect([S.pane, line()]).toEqual(['route', [at]]);
  }
});

it('ignores the second tap of a double tap on a mark, and on a button that opens a pane', async () => {
  /** 100 ms after the first one, however long the draws in between take. Other taps are at another height, `y`. */
  const tapTwice = async (y: number, first: HTMLElement, second: () => HTMLElement): Promise<void> => {
    finger(first).down(200, y).up();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 100);
    await phone.settle();
    finger(second()).down(200, y).up();
    clock.mockRestore();
    await phone.settle();
  };
  await phone.walk([]);
  await tapTwice(700, mark('elfer'), () => root.querySelector<HTMLElement>('.head [data-act=save]')!);
  expect([S.pane, S.saved]).toEqual(['launch', []]);
  await phone.walk([]);
  await tapTwice(300, root.querySelector<HTMLElement>('.fab[data-act=route]')!, map);
  await new Promise(done => setTimeout(done, 400));
  expect([S.pane, line()]).toEqual(['route', []]);
});
it('follows a dragged turnpoint and is calculated again at the end', async () => {
  await phone.walk(drawn);
  const { history } = S.route;
  finger(mark('turn-1')).down(100, 100).to(130, 140).to(160, 150).up();
  await phone.settle();
  expect(line()).toHaveLength(3);
  expect(line()[1]).not.toEqual(B);
  expect([line()[0], line()[2]]).toEqual([A, C]);
  expect(S.route.history).toHaveLength(history.length + 1);
  await phone.go('route-undo');
  expect(line()).toEqual([A, B, C]);
});
it('requests a forecast only for the line at the end of a drag', async () => {
  await phone.walk(drawn);
  const asked = vi.fn<Feed['along']>((...how) => feed.along(...how));
  const lines = (): readonly string[] => [...new Set(asked.mock.calls.map(([points]) => points.join(';')))];
  connect(changed(feed, { along: asked }));
  const hand = finger(mark('turn-1')).down(100, 100).to(130, 140);
  await phone.settle();
  hand.to(160, 150);
  await phone.settle();
  expect(lines()).toEqual([[A, B, C].join(';')]);
  hand.up();
  await phone.settle();
  expect(lines().at(-1)).toBe(line().join(';'));
  /* a line that is drawn by hand has none before its end */
  await phone.go('route-clear', 'route-draw');
  asked.mockClear();
  const pen = finger(map()).down(60, 200).to(90, 200).to(200, 200);
  await phone.settle();
  expect(asked).not.toHaveBeenCalled();
  pen.to(200, 300).up();
  connect(feed);
});
it('is drawn by hand, and a tap ends drawing', async () => {
  await phone.walk(['route', 'route-draw']);
  finger(map()).down(60, 200).to(90, 200).to(200, 200).to(200, 300).to(202, 400).up();
  await phone.settle();
  expect(line()).toHaveLength(3);
  expect(S.route.drawing).toBe(false);
  await phone.go('route-draw');
  finger(map()).down(80, 420).up();
  await eventually(() => {
    expect(line()).toHaveLength(4);
  });
  expect(S.route.drawing).toBe(false);
  await phone.go('route-undo');
  expect(line()).toHaveLength(3);
});

it('can be drawn while a turnpoint is dragged onto another one', async () => {
  await phone.walk(['route', `tap:${A.join()}`, `tap:${B.join()}`]);
  const [x, y] = [100, 100];
  const hand = finger(mark('turn-1')).down(x, y).to(130, 140);
  const [from, to] = line();
  const k = S.map.k;
  hand.to(130 + (from![0] - to![0]) * k, 140 + (from![1] - to![1]) * k);
  await phone.settle();
  hand.up();
  await phone.settle();
  expect(line().length).toBeGreaterThan(0);
});
it.each([
  { start: 'a launch', acts: ['open:elfer', 'glide'] },
  { start: 'a tow field', acts: [...SCREENS['tow field']!, 'glide'] }
])('has a glide with a picture when the goal is $start itself', async ({ acts }) => {
  await phone.walk(acts);
  await phone.go(`tap:${S.site!.at.join()}`);
  expect(root.querySelector('.glide-picture')).not.toBeNull();
});
