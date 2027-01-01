// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useMouse, type Within } from './hooks.ts';

let host: HTMLDivElement;
let target: HTMLDivElement;
let mark: HTMLButtonElement;
let rect: ReturnType<typeof vi.fn<() => DOMRect>>;
let seen: (Within | null)[];

function Probe({ isFree, through }: { readonly isFree?: (el: Element) => boolean; readonly through?: boolean }) {
  const at = useMouse(target, isFree, through);
  seen.push(at);
  return <div data-at={at ? `${at.x},${at.y}` : ''} />;
}

const send = (on: Element, type: string, init: PointerEventInit | WheelEventInit = {}): void => {
  const event =
    type === 'wheel'
      ? new WheelEvent('wheel', { bubbles: true, ...init })
      : new PointerEvent(type, { pointerType: 'mouse', buttons: 0, bubbles: true, ...init });
  on.dispatchEvent(event);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
  host = document.createElement('div');
  target = document.createElement('div');
  mark = document.createElement('button');
  mark.dataset['mark'] = '';
  target.append(mark);
  rect = vi.fn(() => new DOMRect(10, 20, 200, 100));
  target.getBoundingClientRect = rect;
  document.body.append(host, target);
  seen = [];
});

afterEach(() => {
  render(null, host);
  host.remove();
  target.remove();
  vi.useRealTimers();
});

const flush = async (): Promise<void> => {
  vi.advanceTimersByTime(17);
  await Promise.resolve();
};

const mount = async (isFree?: (el: Element) => boolean): Promise<void> => {
  render(<Probe {...(isFree ? { isFree } : {})} />, host);
  await flush();
  seen.length = 0;
  rect.mockClear();
};

it('coalesces pointermove updates into one rAF and one layout read per frame', async () => {
  await mount();

  send(target, 'pointermove', { clientX: 30, clientY: 40 });
  send(target, 'pointermove', { clientX: 70, clientY: 60 });
  send(target, 'pointermove', { clientX: 110, clientY: 70 });

  expect(rect).not.toHaveBeenCalled();
  expect(seen).toEqual([]);

  await flush();

  expect(rect).toHaveBeenCalledTimes(1);
  expect(seen).toEqual([{ x: 0.5, y: 0.5 }]);
});

it('skips getBoundingClientRect when not over a free mouse target and cancels any queued frame', async () => {
  await mount(el => !el.closest('[data-mark]'));

  send(target, 'pointermove', { pointerType: 'touch', clientX: 50, clientY: 50 });
  send(target, 'pointermove', { buttons: 1, clientX: 50, clientY: 50 });
  send(mark, 'pointermove', { clientX: 50, clientY: 50 });
  await flush();

  expect(rect).not.toHaveBeenCalled();
  expect(seen).toEqual([]);

  /* a valid move followed in the same frame by moving onto a mark cancels the queued rAF */
  send(target, 'pointermove', { clientX: 110, clientY: 70 });
  send(mark, 'pointermove', { clientX: 110, clientY: 70 });
  await flush();

  expect(rect).not.toHaveBeenCalled();
  expect(seen).toEqual([]);
});

it.each(['pointerdown', 'pointerleave', 'wheel', 'keydown'] as const)(
  'cancels a pending pointermove rAF on %s so hover does not resurrect',
  async type => {
    await mount();
    send(target, 'pointermove', { clientX: 110, clientY: 70 });
    await flush();
    expect(seen.at(-1)).toEqual({ x: 0.5, y: 0.5 });

    rect.mockClear();
    seen.length = 0;

    /* queue a new move, then cancel in the same frame before the rAF runs */
    send(target, 'pointermove', { clientX: 150, clientY: 90 });
    if (type === 'keydown') target.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    else send(target, type, { clientX: 150, clientY: 90 });
    await flush();

    expect(rect).not.toHaveBeenCalled();
    expect(seen).toEqual([null]);
  }
);

it('cancels a pending pointermove rAF on unmount', async () => {
  await mount();

  send(target, 'pointermove', { clientX: 110, clientY: 70 });
  render(null, host);
  await flush();

  expect(rect).not.toHaveBeenCalled();
  expect(seen).toEqual([]);
});

it('clears hover state when the target is zero-sized or disconnected before rAF flushes', async () => {
  await mount();
  send(target, 'pointermove', { clientX: 110, clientY: 70 });
  await flush();
  expect(seen.at(-1)).toEqual({ x: 0.5, y: 0.5 });

  /* zero-sized element does not produce Infinity/NaN */
  seen.length = 0;
  rect.mockReturnValue(new DOMRect(0, 0, 0, 0));
  send(target, 'pointermove', { clientX: 110, clientY: 70 });
  await flush();
  expect(seen).toEqual([null]);

  /* restore non-zero rect, hover again, then disconnect before rAF flush */
  rect.mockReturnValue(new DOMRect(10, 20, 200, 100));
  send(target, 'pointermove', { clientX: 110, clientY: 70 });
  await flush();
  expect(seen.at(-1)).toEqual({ x: 0.5, y: 0.5 });

  rect.mockClear();
  seen.length = 0;
  send(target, 'pointermove', { clientX: 150, clientY: 90 });
  target.remove();
  await flush();

  expect(rect).not.toHaveBeenCalled();
  expect(seen).toEqual([null]);
});

it('uses the current exclusion when the widget changes', async () => {
  await mount(() => false);
  await mount(() => true);
  send(target, 'pointermove', { clientX: 110, clientY: 70 });
  await flush();
  expect(seen).toEqual([{ x: 0.5, y: 0.5 }]);
});

it('follows through presses, drags and wheel zooms when asked, measuring the box once per drag and leaving the element as none', async () => {
  render(<Probe through />, host);
  await flush();
  seen.length = 0;
  rect.mockClear();
  send(target, 'pointermove', { clientX: 110, clientY: 70 });
  await flush();
  send(target, 'pointerdown', { clientX: 110, clientY: 70, buttons: 1 });
  send(target, 'wheel');
  await flush();
  expect(seen).toEqual([{ x: 0.5, y: 0.5 }]);
  rect.mockClear();
  for (const clientX of [130, 150, 170]) {
    send(target, 'pointermove', { clientX, clientY: 70, buttons: 1 });
    await flush();
  }
  expect(rect).toHaveBeenCalledTimes(1);
  expect(seen.at(-1)).toEqual({ x: 0.8, y: 0.5 });
  // The drag holds the pointer past the map's edge.
  send(target, 'pointermove', { clientX: 260, clientY: 70, buttons: 1 });
  await flush();
  expect(seen.at(-1)).toBeNull();
  // Released, a hover measures afresh.
  send(target, 'pointermove', { clientX: 110, clientY: 70 });
  await flush();
  expect([rect.mock.calls.length, seen.at(-1)]).toEqual([2, { x: 0.5, y: 0.5 }]);
  send(target, 'pointerleave');
  await flush();
  expect(seen.at(-1)).toBeNull();
});

it('measures each new drag and drops stale hover and queued moves on resize', async () => {
  render(<Probe through />, host);
  await flush();
  const held = { clientX: 110, clientY: 70, buttons: 1 };
  const drag = async () => {
    send(target, 'pointerdown', held);
    send(target, 'pointermove', held);
    await flush();
  };
  await drag();
  send(target, 'pointerup');
  rect.mockReturnValue(new DOMRect(10, 20, 400, 100));
  await drag();
  expect(seen.at(-1)).toEqual({ x: 0.25, y: 0.5 });
  send(target, 'pointermove', held);
  rect.mockReturnValue(new DOMRect(10, 20, 400, 200));
  window.dispatchEvent(new Event('resize'));
  await flush();
  expect(seen.at(-1)).toBeNull();
  send(target, 'pointermove', held);
  await flush();
  expect(seen.at(-1)).toEqual({ x: 0.25, y: 0.25 });
});

it('keeps none through a drag that began on a mark, where capture makes its moves look free', async () => {
  render(<Probe isFree={el => !el.closest('[data-mark]')} through />, host);
  await flush();
  send(target, 'pointermove', { clientX: 110, clientY: 70 });
  await flush();
  send(mark, 'pointerdown', { clientX: 110, clientY: 70, buttons: 1 });
  send(target, 'pointermove', { clientX: 130, clientY: 70, buttons: 1 });
  await flush();
  expect(seen.at(-1)).toBeNull();
  send(target, 'pointermove', { clientX: 130, clientY: 70 });
  await flush();
  expect(seen.at(-1)).toEqual({ x: 0.6, y: 0.5 });
});
