// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Stage } from './stage.ts';

const pen = new Proxy({}, { get: () => () => {}, set: () => true });
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout']
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(pen as never);
});
afterEach(() => {
  vi.useRealTimers();
});
/** A map of 400 by 400 px, and a finger on it. */
function openMap() {
  const hands = { tap: vi.fn(), hold: vi.fn(), press: vi.fn(), moved: vi.fn(), settled: vi.fn() };
  const view = { x: 196_000, y: 131_000, k: 2 };
  const stage = new Stage(view, hands, () => {});
  for (const side of ['clientWidth', 'clientHeight']) Object.defineProperty(stage.el, side, { value: 400 });
  stage.el.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
  document.body.replaceChildren(stage.el);
  stage.measure();
  const finger = (type: string, clientX: number): void => {
    stage.el.dispatchEvent(new PointerEvent(`pointer${type}`, { pointerId: 1, clientX, clientY: 200 }));
  };
  /** Drags to the left at half a pixel a millisecond, and lets go. */
  const throwIt = (): void => {
    finger('down', 300);
    for (let x = 292; x >= 200; x -= 8) {
      vi.advanceTimersByTime(16);
      finger('move', x);
    }
    finger('up', 200);
  };
  return { hands, view, stage, finger, throwIt };
}

it('glides on when it is thrown, and comes to rest', () => {
  const { hands, view, stage, throwIt } = openMap();
  throwIt();
  const thrown = view.x;
  vi.advanceTimersByTime(100);
  expect([view.x > thrown, stage.busy]).toEqual([true, true]);
  vi.advanceTimersByTime(3000);
  expect([stage.busy, hands.settled.mock.calls.length]).toEqual([false, 1]);
});
it('comes to rest under a finger that stops it, which is no tap', () => {
  const { hands, view, stage, finger, throwIt } = openMap();
  throwIt();
  vi.advanceTimersByTime(100);
  finger('down', 150);
  const stopped = view.x;
  vi.advanceTimersByTime(80);
  finger('up', 150);
  vi.advanceTimersByTime(600);
  expect([view.x, stage.busy]).toEqual([stopped, false]);
  expect([hands.tap.mock.calls.length, hands.settled.mock.calls.length]).toEqual([0, 1]);
  finger('down', 150);
  finger('up', 150);
  vi.advanceTimersByTime(600);
  expect(hands.tap).toHaveBeenCalledTimes(1);
});
