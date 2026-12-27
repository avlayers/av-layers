// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import { Gestures, HOLD_MS, type Point } from './gestures.ts';

type Say = (type: string, at: Point, id?: number) => void;
interface Picture {
  /** A drag moves an object of the tool. */
  readonly takes?: boolean;
  /** The map is still moving when the finger touches it. */
  readonly isMoving?: boolean;
  /** The page handles the taps on the mark. */
  readonly hasButton?: boolean;
  /** The right mouse button moves it. */
  readonly slides?: boolean;
}
/** A map of 400 by 400 px with a mark, and a log of its gestures. */
function picture({ takes = false, isMoving = false, hasButton = false, slides = false }: Picture = {}) {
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
  new Gestures<Point>(
    el,
    {
      placeAt: at => (at[1] < 0 ? null : at),
      touchStart: () => isMoving,
      drag: hear('drag'),
      ...(slides ? { slide: hear('slide') } : {}),
      pinch: (by, middle, dx, dy) => hear('pinch')(by, middle, dx, dy),
      zoom: by => hear('zoom')(by),
      tap: hear('tap'),
      pressMark: () => hear('press')(),
      doubleTap: hear('twice'),
      longPress: hear('hold'),
      startDrag: () => (takes ? { move: hear('take'), end: hear('leave') } : null),
      release: hear('release')
    },
    { marks: '[data-mark]', ...(hasButton ? { buttons: '[data-mark]' } : {}) }
  );
  const send =
    (on: Element): Say =>
    (type, [clientX, clientY], pointerId = 1) => {
      on.dispatchEvent(new PointerEvent(`pointer${type}`, { pointerId, clientX, clientY, bubbles: true }));
    };
  return { el, heard, say: send(el), onMark: send(el.firstElementChild!), mark: el.firstElementChild! };
}
beforeEach(() => {
  vi.useFakeTimers();
});

it('distinguishes a tap, a double tap and a long press', () => {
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
it('has the right mouse button in place of a long press, so the left one can be down for any time before a drag', () => {
  const { el, heard } = picture();
  const send = (type: string, x: number, button = 0): void => {
    const at = { clientX: x, clientY: 50, bubbles: true };
    el.dispatchEvent(new PointerEvent(`pointer${type}`, { pointerType: 'mouse', button, ...at }));
  };
  send('down', 50);
  vi.advanceTimersByTime(3 * HOLD_MS);
  send('move', 90);
  send('up', 90);
  expect(heard).toEqual(['drag 40 0', expect.stringMatching(/^release/)]);
  send('down', 50, 2);
  send('up', 50, 2);
  expect(heard.slice(2)).toEqual(['hold 50,50']);
  send('down', 50);
  vi.advanceTimersByTime(3 * HOLD_MS);
  send('up', 50);
  vi.advanceTimersByTime(300);
  expect(heard.slice(3)).toEqual(['tap 50,50']);
});
it('reports a mark for a tap and for the Enter key', () => {
  const { heard, onMark, mark } = picture();
  onMark('down', [10, 10]);
  onMark('up', [10, 10]);
  mark.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  mark.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  expect(heard).toEqual(['press', 'press']);
});
it('drops a tap that is followed at once by a tap on a mark', () => {
  const { heard, say, onMark } = picture();
  say('down', [50, 50]);
  say('up', [50, 50]);
  vi.advanceTimersByTime(150);
  onMark('down', [10, 10]);
  onMark('up', [10, 10]);
  vi.advanceTimersByTime(600);
  expect(heard).toEqual(['press']);
});
it.each([
  ['the right button', { button: 2 }],
  ['Shift', { shiftKey: true }]
])('slides with %s if the picture can', (_name, how) => {
  const drag = (slides: boolean): readonly string[] => {
    const { el, heard } = picture({ slides });
    const send = (type: string, clientX: number): void => {
      el.dispatchEvent(
        new PointerEvent(`pointer${type}`, {
          pointerId: 1,
          pointerType: 'mouse',
          clientX,
          clientY: 50,
          bubbles: true,
          ...how
        })
      );
    };
    send('down', 50);
    send('move', 90);
    send('up', 90);
    vi.advanceTimersByTime(600);
    return heard;
  };
  expect(drag(true)[0]).toBe('slide 40 0');
  expect(drag(false)).not.toContain('slide 40 0');
});
it('captures the pointer on a button only once it is dragged', () => {
  const { el, onMark } = picture({ hasButton: true });
  const capture = vi.spyOn(el, 'setPointerCapture');
  onMark('down', [10, 10]);
  expect(capture).not.toHaveBeenCalled();
  onMark('move', [40, 10]);
  onMark('move', [60, 10]);
  expect(capture.mock.calls).toEqual([[1]]);
});
it('takes no slow drag for a long press while the page is busy', () => {
  const { heard, say } = picture();
  say('down', [50, 50]);
  vi.advanceTimersByTime(HOLD_MS);
  /* it comes with the next frame, after the timer */
  say('move', [90, 50]);
  vi.advanceTimersByTime(HOLD_MS);
  expect(heard).toEqual(['drag 40 0']);
});
it('takes no long press for a tap if the page was too busy for its timer', () => {
  const { el, heard } = picture();
  const send = (type: string, timeStamp: number): void => {
    const event = new PointerEvent(`pointer${type}`, { clientX: 50, clientY: 50, bubbles: true });
    el.dispatchEvent(Object.defineProperty(event, 'timeStamp', { value: timeStamp }));
  };
  send('down', 1000);
  send('up', 1000 + HOLD_MS);
  vi.advanceTimersByTime(2 * HOLD_MS);
  expect(heard).toEqual(['hold 50,50']);
});
it('does not report a mark after a long press', () => {
  for (const takes of [false, true]) {
    const { heard, onMark } = picture({ takes });
    onMark('down', [10, 10]);
    vi.advanceTimersByTime(2 * HOLD_MS);
    onMark('up', [10, 10]);
    expect(heard).toEqual([]);
  }
});
it('only drags after a touch that stopped a movement', () => {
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
it('gives a dragged object all movements of its touch', () => {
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
it('starts a drag with the first movement, so a second finger can still pinch', () => {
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
it('does not jump when a finger is added or removed', () => {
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
it('ends a movement that the system cancels', () => {
  const { heard, say } = picture({ takes: true });
  say('down', [50, 50]);
  say('move', [90, 50]);
  say('cancel', [90, 50]);
  say('down', [50, 50]);
  say('cancel', [50, 50]);
  vi.advanceTimersByTime(300);
  expect(heard).toEqual(['take 90,50', 'leave']);
});
