// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import { Fingers, HOLD_MS, type Spot } from './fingers.ts';

type Say = (type: string, at: Spot, id?: number) => void;
interface Picture {
  /** A finger takes something along. */
  readonly takes?: boolean;
  /** The picture still moves when the finger comes down. */
  readonly isMoving?: boolean;
}
/** A picture of 400 by 400 px with a mark in it, and a log of the gestures on it. */
function picture({ takes = false, isMoving = false }: Picture = {}) {
  const el = document.createElement('div');
  el.innerHTML = '<b data-mark></b>';
  Object.defineProperty(el, 'clientWidth', { value: 400 });
  el.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
  const heard: string[] = [];
  const hear =
    (what: string) =>
    (...how: readonly unknown[]): void => {
      heard.push([what, ...how.map(one => (typeof one === 'number' ? Math.round(one * 100) / 100 : one))].join(' '));
    };
  new Fingers<Spot>(
    el,
    {
      aim: at => (at[1] < 0 ? null : at),
      begin: () => isMoving,
      drag: hear('drag'),
      pinch: (by, middle, dx, dy) => hear('pinch')(by, middle, dx, dy),
      zoom: by => hear('zoom')(by),
      tap: hear('tap'),
      press: () => hear('press')(),
      twice: hear('twice'),
      hold: hear('hold'),
      take: () => (takes ? { move: hear('take'), end: hear('leave') } : null),
      release: hear('release')
    },
    { marks: '[data-mark]' }
  );
  const send =
    (on: Element): Say =>
    (type, [clientX, clientY], pointerId = 1) => {
      on.dispatchEvent(new PointerEvent(`pointer${type}`, { pointerId, clientX, clientY, bubbles: true }));
    };
  return { heard, say: send(el), onMark: send(el.firstElementChild!), mark: el.firstElementChild! };
}
beforeEach(() => {
  vi.useFakeTimers();
});

it('tells a tap, two taps and a finger that waits apart', () => {
  const { heard, say } = picture();
  say('down', [50, 50]);
  say('move', [53, 52]);
  say('up', [53, 52]);
  vi.advanceTimersByTime(300);
  expect(heard).toEqual(['tap 50,50']);
  for (let i = 0; i < 2; i++) {
    say('down', [60, 60]);
    say('up', [60, 60]);
  }
  vi.advanceTimersByTime(300);
  say('down', [70, 70]);
  vi.advanceTimersByTime(600);
  say('up', [70, 70]);
  expect(heard.slice(1)).toEqual(['twice 60,60', 'hold 70,70']);
});
it('hears a mark under a finger and under the Enter key', () => {
  const { heard, onMark, mark } = picture();
  onMark('down', [10, 10]);
  onMark('up', [10, 10]);
  mark.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  mark.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  expect(heard).toEqual(['press', 'press']);
});
it('does not press a mark after a long press, which shows its name', () => {
  for (const takes of [false, true]) {
    const { heard, onMark } = picture({ takes });
    onMark('down', [10, 10]);
    vi.advanceTimersByTime(HOLD_MS);
    onMark('up', [10, 10]);
    expect(heard).toEqual([]);
  }
});
it('only drags with a finger that stopped the picture', () => {
  const { heard, say } = picture({ takes: true, isMoving: true });
  say('down', [50, 50]);
  vi.advanceTimersByTime(HOLD_MS);
  say('up', [50, 50]);
  vi.advanceTimersByTime(300);
  expect(heard).toEqual(['release 0,0']);
  say('down', [50, 50]);
  say('move', [90, 50]);
  say('cancel', [90, 50]);
  expect(heard.slice(1)).toEqual(['drag 40 0', 'release 0,0']);
});
it('leaves what is taken to the finger that took it', () => {
  const { heard, say } = picture({ takes: true });
  say('down', [50, 50]);
  say('move', [90, 50]);
  say('down', [200, 200], 2);
  say('move', [300, 300], 2);
  say('up', [300, 300], 2);
  say('move', [90, -5]);
  say('up', [90, -5]);
  expect(heard).toEqual(['take 90,50', 'leave']);
});
it('takes nothing before the finger moves, so two fingers still pinch', () => {
  const { heard, say } = picture({ takes: true });
  say('down', [100, 100]);
  say('move', [102, 100]);
  say('down', [200, 100], 2);
  say('move', [300, 100], 2);
  say('up', [300, 100], 2);
  say('move', [100, 110]);
  say('up', [100, 110]);
  expect(heard).toEqual(['pinch 2 200,100 50 0', 'drag 0 10', 'release 0,0']);
});
it('does not jump when a finger comes to two others, or leaves them', () => {
  const { heard, say } = picture();
  say('down', [100, 100]);
  say('down', [200, 100], 2);
  say('down', [300, 300], 3);
  say('up', [100, 100]);
  say('move', [200, 101], 2);
  const [by, , dx, dy] = heard.at(-1)!.replace('pinch ', '').split(' ').map(Number);
  expect(by).toBeCloseTo(1, 1);
  expect([dx, dy]).toEqual([0, 0.5]);
  say('up', [200, 101], 2);
  say('up', [300, 300], 3);
  vi.advanceTimersByTime(300);
  expect(heard.some(what => what.startsWith('tap'))).toBe(false);
});
it('ends a movement the phone took away', () => {
  const { heard, say } = picture({ takes: true });
  say('down', [50, 50]);
  say('move', [90, 50]);
  say('cancel', [90, 50]);
  say('down', [50, 50]);
  say('cancel', [50, 50]);
  vi.advanceTimersByTime(300);
  expect(heard).toEqual(['take 90,50', 'leave']);
});
