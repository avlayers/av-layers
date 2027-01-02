/** The frame loop and what runs in it (animations, play, commands) go on after a throw. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/* Frames run by hand: a rethrow from a real frame callback would be an unhandled error. */
let queued: FrameRequestCallback[] = [];
const runFrame = (): void => {
  const due = queued;
  queued = [];
  for (const callback of due) callback(performance.now() + 1000);
};
let frames: typeof import('./frames.ts');
beforeEach(async () => {
  queued = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => queued.push(callback));
  vi.resetModules();
  frames = await import('./frames.ts');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
const boom = new Error('boom');
const thrower = (): never => {
  throw boom;
};

it('runs every step and draws after one throws, then throws the first error and keeps framing', async () => {
  const { animate, isAnimating } = await import('./motion.ts');
  const [draw, later, next] = [vi.fn(), vi.fn(), vi.fn()];
  frames.setDraw(draw);
  frames.nextFrame(thrower);
  animate('camera', 300, later);
  frames.nextFrame(() => {
    throw new Error('second');
  });
  frames.render();
  expect(later).not.toHaveBeenCalled();
  expect(runFrame).toThrow(boom);
  expect([later.mock.calls.length, isAnimating('camera'), draw.mock.calls.length]).toEqual([1, false, 1]);
  frames.nextFrame(next);
  runFrame();
  expect(next).toHaveBeenCalledOnce();
});
it('cancels a step, also one whose frame has begun, and runs the same step twice', () => {
  const step = vi.fn();
  let cancel = (): void => {};
  frames.nextFrame(() => cancel());
  cancel = frames.nextFrame(step);
  frames.nextFrame(step);
  frames.nextFrame(step);
  runFrame();
  expect(step).toHaveBeenCalledTimes(2);
});
it.each([false, true])('ends an animation whose step throws, still=%s', async still => {
  const [{ animate, isAnimating }, { S }] = await Promise.all([import('./motion.ts'), import('./state.ts')]);
  S.hasNoMotion = still;
  const done = vi.fn();
  const start = (): void => animate('camera', 300, thrower, done);
  if (still) expect(start).toThrow(boom);
  else {
    start();
    expect(runFrame).toThrow(boom);
  }
  expect([isAnimating('camera'), done.mock.calls.length]).toEqual([false, 1]);
});
it('stops play when a film throws', async () => {
  const [{ film }, { actText }, { S }] = await Promise.all([
    import('./clockwork.ts'),
    import('./run.ts'),
    import('./state.ts')
  ]);
  film('route', { start: () => {}, step: thrower });
  S.pane = 'route';
  actText('play');
  expect(S.play).toBe(true);
  expect(runFrame).toThrow(boom);
  expect(S.play).toBe(false);
});
it('draws after a command throws and tells no watcher', async () => {
  const { actText, define, watch } = await import('./run.ts');
  const [draw, heard] = [vi.fn(), vi.fn()];
  frames.setDraw(draw);
  watch(heard);
  define({ zoom: thrower });
  expect(() => actText('zoom:1')).toThrow(boom);
  runFrame();
  expect([draw.mock.calls.length, heard.mock.calls.length]).toEqual([1, 0]);
});
