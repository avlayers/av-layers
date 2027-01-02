/** Answers read ahead of the screen (`RequestCache.ahead`). */
import { beforeEach, expect, it, vi } from 'vitest';
import { mapSourceWith } from '../../test/mapsource.ts';
import { viewOf } from './view.ts';
import { LOADING, ready, valueOf } from '../reading.ts';
import { createLiveFeed } from './index.ts';
import { RequestCache, type Load } from './requests.ts';

let requests: RequestCache;
let now = 0;
let told: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
  vi.useFakeTimers();
  now = 0;
  requests = new RequestCache(
    () => true,
    () => now
  );
  told = vi.fn<() => void>();
  requests.subscribe(told);
  return () => vi.useRealTimers();
});
const settle = () => vi.advanceTimersByTimeAsync(20);
function draw<T>(read: () => T): T {
  requests.beginDraw();
  const answer = read();
  requests.endDraw();
  return answer;
}
/** Loads that the test answers, with how each was started. */
function byHand() {
  const calls: {
    done(value: number): void;
    fail(): void;
    publish(part: number): void;
    readonly signal: AbortSignal;
    readonly isVisible: boolean;
  }[] = [];
  const load: Load<number> = (signal, publish, _before, isVisible) =>
    new Promise((done, fail) => {
      calls.push({ done, fail: () => fail(new Error('500')), publish, signal, isVisible: isVisible() });
    });
  return { calls, load };
}

it('sacrifices unvisited fields before either half of a comparison', async () => {
  const read = (key: string) => requests.read('field', key, async () => key);
  draw(() => {
    read('Mon');
    requests.ahead(() => [read('Tue'), read('Wed')], 1);
  });
  await settle();
  now++;
  draw(() => read('Tue'));
  now++;
  draw(() => requests.ahead(() => read('Mon'), 2));
  expect(requests.clearHidden(['field'], true)).toBe(true);
  expect(requests.held('field')).toEqual([
    ['Tue', 'Tue'],
    ['Mon', 'Mon']
  ]);
  expect(requests.aheadLost).toEqual({ room: 1, any: 1 });
});

it('loads behind the screen, without its pause, draws only whole answers, and keeps the answer through the draws of its pass', async () => {
  const { calls, load } = byHand();
  requests.ahead(() => requests.read('field', 'h1', load, { wait: 90 }), 1);
  await settle();
  expect(calls.map(({ isVisible }) => isVisible)).toEqual([false]);
  draw(() => null);
  expect(calls[0]!.signal.aborted).toBe(false);
  /* a part off the screen draws nothing, a whole answer draws once */
  calls[0]!.publish(4);
  await settle();
  expect(told).not.toHaveBeenCalled();
  calls[0]!.done(5);
  await settle();
  expect(told).toHaveBeenCalledTimes(1);
  expect(requests.ahead(() => requests.read('field', 'h1', load), 1)).toEqual(ready(5));
});
it('repeats the selected hour on a new run when a neighbour shares its profile batch', async () => {
  const visible = vi.fn();
  const neighbour = vi.fn();
  const read = (repeat: () => void) => requests.read('cell-hour', 'f10,f11,f12', async () => 1, { repeat });
  draw(() => {
    read(visible);
    requests.ahead(() => read(neighbour), 1, true);
  });
  await settle();
  expect(await requests.prefetch(repeat => repeat())).toBe(true);
  expect(visible).toHaveBeenCalledOnce();
  expect(neighbour).not.toHaveBeenCalled();
});

it('finishes a passed slot without starting or retrying any other work', async () => {
  const { calls, load } = byHand();
  const read = (hour: number) => requests.read('wind', String(hour), load);
  draw(() => [read(1), read(2)]);
  await settle();
  calls[1]!.fail();
  await settle();
  now = 4000;
  draw(() => requests.ahead(() => [1, 2, 3].map(read), 2, 'keep'));
  await settle();
  expect(calls).toHaveLength(2);
  expect(requests.known('wind', '3')).toBeNull();
  expect(calls[0]!.signal.aborted).toBe(false);
  calls[0]!.done(7);
  await settle();
  now++;
  expect(draw(() => read(1))).toEqual(ready(7));
});
it('keeps the next hour loading when Play stops and only look-ahead reads it', async () => {
  const { calls, load } = byHand();
  const read = () => requests.read('wind', 'next', load);
  draw(read);
  await settle();
  now = 16;
  draw(() => requests.ahead(read, 1));
  expect(calls[0]!.signal.aborted).toBe(false);

  now = 320;
  draw(() => requests.ahead(read, 1));
  await settle();
  expect(calls).toHaveLength(1);
  calls[0]!.done(7);
  await settle();
  expect(draw(read)).toEqual(ready(7));
});

it('drops work handed to look-ahead on the next pass and keeps the visible answer out of its losses', async () => {
  const { calls, load } = byHand();
  const next = () => requests.read('wind', 'next', load);
  const shown = () => requests.read('wind', 'shown', async () => 1);
  draw(next);
  await settle();
  now = 16;
  draw(() => {
    shown();
    requests.ahead(() => [next(), shown()], 1);
  });
  await settle();
  expect(calls[0]!.signal.aborted).toBe(false);
  now = 32;
  draw(() => requests.ahead(() => null, 2));
  expect(calls[0]!.signal.aborted).toBe(true);
  requests.clearHidden(['wind']);
  expect(requests.aheadLost).toEqual({ any: 0, room: 0 });
});

it('reclaims a running load when Play resumes, and cancels it if the map then goes away', async () => {
  const { calls, load } = byHand();
  const next = () => requests.read('wind', 'next', load);
  draw(next);
  await settle();
  now = 16;
  draw(() => requests.ahead(next, 1));
  now = 32;
  draw(next);
  await settle();
  expect(calls).toHaveLength(1);
  expect(calls[0]!.signal.aborted).toBe(false);
  now = 48;
  draw(() => null);
  expect(calls[0]!.signal.aborted).toBe(true);
});

it('retries a failed handoff only when the screen asks for it or a new pass begins', async () => {
  const { calls, load } = byHand();
  const next = () => requests.read('wind', 'next', load);
  draw(next);
  await settle();
  now = 16;
  draw(() => requests.ahead(next, 1));
  calls[0]!.fail();
  await settle();
  now = 32;
  expect(draw(() => requests.ahead(next, 1)).state).toBe('blank');
  await settle();
  expect(calls).toHaveLength(1);
  expect(draw(next)).toEqual(LOADING);
  await settle();
  expect(calls.map(call => call.isVisible)).toEqual([true, true]);
});

it('starts a delayed request in the background if only look-ahead still wants it', async () => {
  const { calls, load } = byHand();
  const next = () => requests.read('wind', 'next', load, { wait: 90 });
  draw(() => requests.read('wind', 'shown', async () => 1, { wait: 90 }));
  await settle();
  now = 16;
  draw(next);
  now = 32;
  draw(() => requests.ahead(next, 1));
  await vi.advanceTimersByTimeAsync(100);
  expect(calls.map(call => call.isVisible)).toEqual([false]);
});

it('cancels what still loads for an earlier pass, and trims complete answers only 30 s after their last pass', async () => {
  const { calls, load } = byHand();
  requests.ahead(() => requests.read('field', 'h1', load, { max: 1 }), 1);
  requests.ahead(() => requests.read('field', 'h2', load, { max: 1 }), 1);
  await settle();
  calls[0]!.done(1);
  await settle();
  requests.ahead(() => requests.read('field', 'h3', load, { max: 1 }), 2);
  await settle();
  draw(() => null);
  expect(calls.map(({ signal }) => signal.aborted)).toEqual([false, true, false]);
  calls[2]!.done(3);
  await settle();
  draw(() => null);
  expect(requests.held('field').map(([key]) => key)).toEqual(['h1', 'h3']);
  expect(requests.aheadLost).toEqual({ any: 0, room: 0 });
  now = 30_000;
  requests.ahead(() => null, 3);
  draw(() => null);
  expect(requests.held('field')).toHaveLength(1);
  expect(requests.aheadLost.any).toBe(1);
});
it.each([false, true])('keeps a promoted hour for the rest of its original grace (pressure: %s)', async pressure => {
  const load = vi.fn(async () => 1);
  const release = vi.fn();
  const first = () => requests.read('wind', 'first', load, { max: 1, release });
  requests.ahead(first, 1);
  await settle();
  now = 500;
  expect(draw(first)).toEqual(ready(1));
  now = 1000;
  draw(() => requests.ahead(() => requests.read('wind', 'next', async () => 2, { release }), 2));
  await settle();
  expect(release).not.toHaveBeenCalled();
  now = 3000;
  expect(draw(first)).toEqual(ready(1));
  expect(load).toHaveBeenCalledOnce();
  now = 4000;
  draw(() => null);
  if (pressure) {
    requests.clearHidden(['wind']);
    expect(requests.held('wind')).toHaveLength(0);
    expect(requests.aheadLost).toEqual({ any: 1, room: 1 });
  } else {
    now = 30_000;
    draw(() => null);
    expect(requests.held('wind')).toEqual([['next', 2]]);
    expect(requests.aheadLost).toEqual({ any: 0, room: 0 });
  }
  expect(release).toHaveBeenCalledWith(1);
});
it('is not repeated for a newer run, and counts what the screen takes for its room', async () => {
  const { calls, load } = byHand();
  requests.ahead(() => requests.read('field', 'h1', load, { repeat: () => requests.read('field', 'h1+', load) }), 1);
  await settle();
  calls[0]!.done(1);
  await settle();
  draw(() => requests.read('field', 'shown', async () => 2));
  await settle();
  expect(await requests.prefetch(read => read())).toBe(true);
  expect(calls).toHaveLength(1);
  requests.clearHidden(['field']);
  expect(requests.aheadLost).toEqual({ any: 1, room: 1 });
});
it('reports fresh eviction counts through the live feed and preserves the previous draw’s snapshot', async () => {
  const begin = vi.spyOn(RequestCache.prototype, 'beginDraw');
  const live = createLiveFeed({ api: 'https://example.test' });
  try {
    live.beginDraw();
    const cache = begin.mock.contexts[0] as RequestCache;
    const before = live.aheadLost;
    live.ahead(() => cache.read('field', 'h1', async () => 1), 1);
    live.endDraw();
    await settle();
    cache.clearHidden(['field']);
    const afterPressure = live.aheadLost;
    live.ahead(() => cache.read('field', 'h2', async () => 2), 2);
    await settle();
    cache.forget('field', 'h2');
    expect([before, afterPressure, live.aheadLost]).toEqual([
      { any: 0, room: 0 },
      { any: 1, room: 1 },
      { any: 2, room: 1 }
    ]);
  } finally {
    live.dispose();
  }
});
it('tries a failed answer again in the next pass, or after a retry', async () => {
  const { calls, load } = byHand();
  const ahead = (pass: number) => requests.ahead(() => requests.read('field', 'h1', load), pass);
  ahead(1);
  await settle();
  calls[0]!.fail();
  await settle();
  expect(ahead(1).state).toBe('blank');
  expect(ahead(2)).toEqual(LOADING);
  await settle();
  calls[1]!.fail();
  await settle();
  requests.retry();
  expect(ahead(2)).toEqual(LOADING);
  await settle();
  expect(calls.map(({ isVisible }) => isVisible)).toEqual([false, false, false]);
});
it('does not count an answer that the screen has shown as lost', async () => {
  requests.ahead(() => requests.read('field', 'h1', async () => 1), 1);
  await settle();
  draw(() => requests.read('field', 'h1', async () => 1));
  now = 1;
  draw(() => null);
  requests.clearHidden(['field']);
  expect([requests.held('field').length, requests.aheadLost]).toEqual([0, { any: 0, room: 0 }]);
});
it('starts a failure of the screen ahead once its pause is over, and does not count an answer on the screen as one ahead', async () => {
  const { calls, load } = byHand();
  draw(() => requests.read('field', 'h1', load));
  await settle();
  calls[0]!.fail();
  await settle();
  expect(requests.ahead(() => requests.read('field', 'h1', load), 1).state).toBe('blank');
  await settle();
  now = 2000;
  expect(requests.ahead(() => requests.read('field', 'h1', load), 1)).toEqual(LOADING);
  await settle();
  calls[1]!.done(1);
  await settle();
  requests.beginDraw();
  requests.read('field', 'h1', load);
  requests.ahead(() => requests.read('field', 'h1', load), 2);
  requests.endDraw();
  now = 3000;
  draw(() => null);
  requests.clearHidden(['field']);
  expect([calls.map(({ isVisible }) => isVisible), requests.aheadLost]).toEqual([[true, false], { any: 0, room: 0 }]);
});
it('does not start a failed answer again, and the screen starts it at once', async () => {
  const { calls, load } = byHand();
  requests.ahead(() => requests.read('field', 'h1', load), 1);
  await settle();
  calls[0]!.fail();
  await settle();
  expect(requests.ahead(() => requests.read('field', 'h1', load), 1).state).toBe('blank');
  await settle();
  expect(calls).toHaveLength(1);
  expect(draw(() => requests.read('field', 'h1', load))).toEqual(LOADING);
  await settle();
  expect(calls.map(({ isVisible }) => isVisible)).toEqual([false, true]);
});
it('promotes the same in-flight answer and keeps cancellation with the new owner', async () => {
  const { calls, load } = byHand();
  const next = () => requests.read('field', 'h1', load);
  requests.ahead(next, 1);
  await settle();
  now = 20;
  draw(next);
  requests.ahead(() => null, 2);
  await settle();
  expect(calls).toHaveLength(1);
  expect(calls[0]!.signal.aborted).toBe(false);
  calls[0]!.done(7);
  await settle();
  expect(draw(next)).toEqual(ready(7));
});

it('treats a failure after promotion as a failed visible read', async () => {
  const { calls, load } = byHand();
  const next = () => requests.read('field', 'h1', load);
  requests.ahead(next, 1);
  await settle();
  now = 20;
  draw(next);
  calls[0]!.fail();
  await settle();
  expect(draw(next).state).toBe('blank');
  expect(calls).toHaveLength(1);
  now += 2000;
  draw(next);
  await settle();
  expect(calls[1]!.isVisible).toBe(true);
  now++;
  draw(() => null);
  expect(calls[1]!.signal.aborted).toBe(true);
});
it('keeps displayed scalar fields through comparison without pinning a neighbouring pan', async () => {
  const { requests: cache, maps } = mapSourceWith({});
  const view = viewOf([195_000, 129_000, 196_000, 130_000]);
  const { frame } = valueOf(maps.viewAt([195_000, 129_000, 196_000, 130_000], 0, { model: null }))!;
  const read = (what: string, load: () => Promise<string>) =>
    maps.read({ kind: 'field', frame, view, what, load, max: 1, repeat() {} });
  const original = () => read('climb', async () => 'Monday');
  original();
  await vi.advanceTimersByTimeAsync(200);
  cache.beginDraw();
  expect(original()).toEqual(ready('Monday'));
  cache.endDraw();
  await vi.advanceTimersByTimeAsync(300);
  cache.beginDraw();
  read('rain', async () => 'Tuesday');
  cache.endDraw();
  expect(cache.peek(original)).toEqual(ready('Monday'));
  await vi.advanceTimersByTimeAsync(30_000);
  cache.beginDraw();
  read('rain', async () => 'Tuesday');
  cache.endDraw();
  expect(cache.peek(original)).toBe(LOADING);
});
