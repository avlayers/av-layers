// @vitest-environment happy-dom
/** The line of a route: every way it changes, and the way back. */
import { expect, it } from 'vitest';
import type { Pos } from '@av/pilot';
import { S } from '../src/core/state.ts';
import { finger } from './hand.ts';
import { eventually, openPhone, quietly } from './phone.ts';
import { SCREENS } from './screens.ts';

quietly();
const phone = await openPhone();
const { root } = phone;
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

it('goes back over everything, one step at a time', async () => {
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
it('keeps no step that changes nothing', async () => {
  await phone.walk(drawn);
  await phone.go('route-loop');
  const { past } = S.route;
  await phone.go('route-loop', 'route-loop', `tap:${A.join()}`);
  expect(S.route.past).toHaveLength(past.length);
  expect(line()).toEqual([A, B, C, A]);
});
it('takes no turnpoint more than a link can carry, and says so', async () => {
  const at = (i: number): Pos => [195_800 + (i % 6) * 40, 128_700 + Math.floor(i / 6) * 40];
  const most = Array.from({ length: 30 }, (_, i) => at(i).join());
  await phone.walk([`route-set:${most.slice(0, 29).join(';')}`]);
  await phone.go(`tap:${most[29]}`);
  expect([line().length, phone.said]).toEqual([30, []]);
  await phone.go(`tap:${at(30).join()}`);
  expect(line()).toHaveLength(30);
  expect(phone.said).toMatchObject([{ icon: 'route', done: false }]);
});
it('takes a launch by its own place, from a finger and from the keyboard', async () => {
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

it('follows the finger that takes a turnpoint, and is worked out again when it leaves', async () => {
  await phone.walk(drawn);
  const { past } = S.route;
  finger(mark('turn-1')).down(100, 100).to(130, 140).to(160, 150).up();
  await phone.settle();
  expect(line()).toHaveLength(3);
  expect(line()[1]).not.toEqual(B);
  expect([line()[0], line()[2]]).toEqual([A, C]);
  expect(S.route.past).toHaveLength(past.length + 1);
  await phone.go('route-undo');
  expect(line()).toEqual([A, B, C]);
});
it('is what the pencil draws, and a tap puts the pencil away', async () => {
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

it('is drawn while a finger pulls one turnpoint over another', async () => {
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
