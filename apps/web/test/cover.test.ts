// @vitest-environment happy-dom
/** The pane covers a part of the map. In this page the time bar is 88 px high, and every row of a pane 60 px. */
import { expect, it } from 'vitest';
import { S } from '../src/core/state.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { covered, rests } from '../src/parts/pane/index.ts';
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
const { below: belowAtFirst } = mapStage()!.size;
/** Waits until the pane is at rest. */
const rested = (): Promise<void> =>
  eventually(() => {
    expect(covered()[0]).toBe(Math.round(rests()[0]));
  });

it('knows the height of the time bar at the first draw', () => {
  expect(belowAtFirst).toBe(BAR);
});
it('lists the same launches at every height of the pane', async () => {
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
it('keeps the map in place while a route is drawn by hand', async () => {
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
it('opens the full screen at the open page', async () => {
  const offsets = new Map(['windgram', 'meteogram', 'sounding', 'models'].map((id, i) => [id, i * 700]));
  Object.defineProperties(HTMLElement.prototype, {
    offsetTop: {
      configurable: true,
      get: function (this: HTMLElement) {
        return offsets.get(this.dataset['section'] ?? '') ?? 0;
      }
    },
    scrollHeight: { configurable: true, get: () => 5000 }
  });
  await phone.walk(['open:elfer', 'page:sounding']);
  await rested();
  S.tall = true;
  await phone.settle();
  await rested();
  expect(root.querySelector('.story')!.scrollTop).toBe(1400);
  expect(S.page).toBe('sounding');
});
