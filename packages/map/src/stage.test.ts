// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Stage, type Ground, type Parts } from './stage.ts';

/** A pen that draws nothing. */
const penOn = (canvas: HTMLCanvasElement) =>
  new Proxy({}, { get: (_, name) => (name === 'canvas' ? canvas : () => {}), set: () => true });
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout']
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return penOn(this) as never;
  });
});
afterEach(() => {
  vi.useRealTimers();
});
/** A map of 400 by 400 px, and a finger on it. */
function openMap({ isStill = false, paint = (_: Stage, _parts: Parts): void => {} } = {}) {
  const handlers = {
    tap: vi.fn(),
    longPress: vi.fn(),
    pressMark: vi.fn(),
    moved: vi.fn(),
    settled: vi.fn(),
    isStill: () => isStill
  };
  const view = { x: 196_000, y: 131_000, k: 2 };
  const stage = new Stage(view, handlers, paint);
  for (const side of ['clientWidth', 'clientHeight']) Object.defineProperty(stage.el, side, { value: 400 });
  stage.el.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);
  document.body.replaceChildren(stage.el);
  stage.measure();
  const finger = (type: string, clientX: number): void => {
    stage.el.dispatchEvent(new PointerEvent(`pointer${type}`, { pointerId: 1, clientX, clientY: 200 }));
  };
  /** Drags to the left at 0.5 px/ms and releases. */
  const throwIt = (): void => {
    finger('down', 300);
    for (let x = 292; x >= 200; x -= 8) {
      vi.advanceTimersByTime(16);
      finger('move', x);
    }
    finger('up', 200);
  };
  return { handlers, view, stage, finger, throwIt };
}

it('shows only the canvases that have a drawing', () => {
  let names: readonly Parameters<Stage['sheet']>[0][] = [];
  const { stage } = openMap({
    paint(map) {
      for (const name of ['colours', 'lines', 'flow', 'top'] as const) map.clear(name);
      for (const name of names) map.sheet(name);
    }
  });
  const shown = (...drawn: typeof names): readonly (string | undefined)[] => {
    names = drawn;
    stage.draw();
    return [...stage.el.querySelectorAll('canvas')].filter(el => !el.hidden).map(({ dataset }) => dataset['sheet']);
  };
  expect([shown('lines', 'top'), shown('top'), shown('colours', 'top'), shown()]).toEqual([
    ['lines', 'top'],
    ['top'],
    ['colours', 'top'],
    []
  ]);
});
it('joins a queued draw to this frame and finishes its reads exactly once', () => {
  const paint = vi.fn();
  const finish = vi.fn();
  const { stage } = openMap({ paint });
  stage.redraw(finish);
  stage.redraw(undefined, true);
  expect(paint).toHaveBeenCalledWith(stage, 'all');
  expect(finish).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(20);
  expect(paint).toHaveBeenCalledOnce();
  expect(finish).toHaveBeenCalledOnce();
});

it('draws only the labels again for a pane beside the map, which stays in place', () => {
  const drawn: Parts[] = [];
  const { stage } = openMap({ paint: (_, parts) => void drawn.push(parts) });
  const partsAfter = (change: () => void): readonly Parts[] => {
    drawn.length = 0;
    change();
    vi.advanceTimersByTime(20);
    return [...drawn];
  };
  const pane = (right: number, below = 0): void => stage.cover({ below, beside: 0, behind: { left: 0, right } });
  pane(0);
  vi.advanceTimersByTime(20);
  expect(partsAfter(() => pane(100))).toEqual(['labels']);
  expect(partsAfter(() => pane(200, 80))).toEqual(['all']);
  expect(
    partsAfter(() => {
      pane(100, 80);
      stage.redraw();
      pane(50, 80);
    })
  ).toEqual(['all']);
});
it('sets the scale of a canvas that nobody clears again when the land arrives, which resets it', () => {
  const scaled: (string | undefined)[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const { dataset } = this;
    return { canvas: this, clearRect() {}, setTransform: () => scaled.push(dataset['sheet']) } as never;
  });
  const { stage } = openMap({ paint: map => void map.sheet('flow') });
  stage.draw();
  stage.draw();
  expect(scaled).toEqual(['flow']);
  stage.use({
    el: document.createElement('div'),
    range: stage.range,
    resize() {},
    draw() {}
  } as Partial<Ground> as Ground);
  stage.draw();
  expect(scaled).toEqual(['flow', 'flow']);
});
it('continues to move after a fast release, and comes to rest', () => {
  const { handlers, view, stage, throwIt } = openMap();
  throwIt();
  const thrown = view.x;
  vi.advanceTimersByTime(100);
  expect([view.x > thrown, stage.busy]).toEqual([true, true]);
  vi.advanceTimersByTime(3000);
  expect([stage.busy, handlers.settled.mock.calls.length]).toEqual([false, 1]);
});
it('never jumps back, also if the time of a frame is earlier than that of the touch', () => {
  const nextFrame = requestAnimationFrame;
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => nextFrame(now => run(now - 30)));
  const { view, throwIt } = openMap();
  throwIt();
  const seen = [view.x];
  for (let i = 0; i < 12; i++) {
    vi.advanceTimersByTime(16);
    seen.push(view.x);
  }
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  expect(seen.at(-1)).toBeGreaterThan(seen[0]!);
});
it('stops at a touch, which is then not a tap', () => {
  const { handlers, view, stage, finger, throwIt } = openMap();
  throwIt();
  vi.advanceTimersByTime(100);
  finger('down', 150);
  const stopped = view.x;
  vi.advanceTimersByTime(80);
  finger('up', 150);
  vi.advanceTimersByTime(600);
  expect([view.x, stage.busy]).toEqual([stopped, false]);
  expect([handlers.tap.mock.calls.length, handlers.settled.mock.calls.length]).toEqual([0, 1]);
  finger('down', 150);
  finger('up', 150);
  vi.advanceTimersByTime(600);
  expect(handlers.tap).toHaveBeenCalledTimes(1);
});
it('does not continue after a release with reduced motion', () => {
  const { view, throwIt } = openMap({ isStill: true });
  throwIt();
  const released = view.x;
  vi.advanceTimersByTime(1000);
  expect(view.x).toBe(released);
});
it('ends an animation of the camera with every zoom and drag, and once for each movement', () => {
  const { handlers, stage, finger } = openMap();
  const tap = (): void => {
    finger('down', 200);
    finger('up', 200);
  };
  const movements: readonly (() => void)[] = [
    () => stage.zoom(1.35),
    () => {
      tap();
      vi.advanceTimersByTime(80);
      tap();
    },
    () => void stage.el.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, cancelable: true })),
    () => {
      finger('down', 200);
      finger('move', 220);
      finger('move', 240);
      finger('up', 240);
    }
  ];
  movements.forEach((move, i) => {
    move();
    expect([handlers.moved.mock.calls.length, stage.busy], `movement ${i}`).toEqual([i + 1, true]);
    vi.advanceTimersByTime(600);
    expect(stage.busy).toBe(false);
  });
});

it('finishes once after a shared frame, including a skipped or failed paint', () => {
  const paint = vi.fn();
  const { stage } = openMap({ paint });
  const finish = vi.fn();
  stage.redraw(finish);
  stage.redraw();
  stage.draw();
  expect(finish).not.toHaveBeenCalled();
  vi.advanceTimersByTime(20);
  expect(finish).toHaveBeenCalledOnce();
  stage.redraw(finish);
  stage.el.remove();
  vi.advanceTimersByTime(20);
  expect(finish).toHaveBeenCalledTimes(2);
  document.body.append(stage.el);
  paint.mockImplementationOnce(() => {
    throw new Error('map');
  });
  stage.redraw(finish);
  expect(() => vi.advanceTimersByTime(20)).toThrow('map');
  expect(finish).toHaveBeenCalledTimes(3);
});
