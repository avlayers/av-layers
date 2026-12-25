// @vitest-environment happy-dom
/** The pane covers a part of the map. In this page the bar of time is 88 px high, and every row of a pane 60 px. */
import { expect, it } from 'vitest';
import { S } from '../src/core/state.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { covered } from '../src/parts/pane/index.ts';
import { finger } from './hand.ts';
import { eventually, openPhone, quietly } from './phone.ts';

const BAR = 88;
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
  get(this: HTMLElement) {
    return this.matches('.timebar') ? BAR : 0;
  }
});
Element.prototype.getBoundingClientRect = function () {
  return new DOMRect(0, 0, 390, this.closest('[data-pane-page]') ? 60 : 844);
};
quietly();
const phone = await openPhone();
const { root } = phone;
/** Waits until the pane rests. */
const rested = (): Promise<void> => {
  let last = NaN;
  return eventually(() => {
    const before = last;
    [last] = covered();
    expect(last).toBe(before);
  });
};

it('knows at the first draw what the bar of time covers', () => {
  expect(mapStage()!.size.below).toBe(BAR);
});
it('lists the same launches however high the list is pulled', async () => {
  await phone.walk(['list:view', 'board']);
  await rested();
  const names = (): string[] => [...root.querySelectorAll('.board-row b')].map(name => name.textContent);
  const [below] = covered();
  const before = names();
  S.tall = true;
  await phone.settle();
  await rested();
  await phone.settle();
  expect(covered()[0]).toBeGreaterThan(below + 100);
  expect(names()).toEqual(before);
});
it('keeps the ground still under a finger that draws a route', async () => {
  await phone.walk(['route', 'route-draw']);
  await rested();
  const [below] = covered();
  const line = finger(mapStage()!.el).down(100, 100);
  for (let x = 120; x <= 260; x += 20) {
    line.to(x, 100 + x / 4);
    await phone.settle();
  }
  expect([S.route.points.length > 2, covered()[0]]).toEqual([true, below]);
  line.up();
  await phone.settle();
  await rested();
  expect(covered()[0]).toBeGreaterThan(below);
});
it('opens the full screen at the page that was open', async () => {
  const offsets = new Map(['sky', 'why', 'sound', 'models'].map((id, i) => [id, i * 700]));
  Object.defineProperties(HTMLElement.prototype, {
    offsetTop: { configurable: true, get: function (this: HTMLElement) { return offsets.get(this.dataset['section'] ?? '') ?? 0; } },
    scrollHeight: { configurable: true, get: () => 5000 }
  });
  await phone.walk(['open:elfer', 'page:sound']);
  await rested();
  S.tall = true;
  await phone.settle();
  await rested();
  expect(root.querySelector('.story')!.scrollTop).toBe(1400);
  expect(S.page).toBe('sound');
});
