import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createForecastRequestScheduler } from '@av/client';
import { blank, LOADING, ready, unserved } from '../reading.ts';
import { NoResponse } from './network.ts';
import { RequestCache } from './requests.ts';

let requests: RequestCache;
let told: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
  vi.useFakeTimers();
  requests = new RequestCache();
  told = vi.fn<() => void>();
  requests.subscribe(told);
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const settle = () => pass(20);
/** The pause before the requests of an hour. */
const HOUR = { wait: 90 };
/** A draw of the whole screen. */
function draw<T>(read: () => T): T {
  requests.beginDraw();
  const answer = read();
  requests.endDraw();
  return answer;
}
/** A request that the test answers. */
function byHand<T>() {
  const calls: { done(value: T): void; fail(error?: Error): void; readonly signal: AbortSignal }[] = [];
  const load = (signal: AbortSignal): Promise<T> =>
    new Promise((done, fail) => {
      calls.push({ done, fail: (error = new Error('cut')) => fail(error), signal });
    });
  return { calls, load };
}
const broken = async (): Promise<never> => {
  throw new Error('500');
};
const unheard = async (): Promise<never> => {
  throw new NoResponse('Failed to fetch');
};

describe('requests', () => {
  it('are sent once and notify every subscriber', async () => {
    const load = vi.fn(async () => 7);
    expect(requests.read('a', 'k', load)).toBe(LOADING);
    requests.read('a', 'k', load);
    await settle();
    expect(requests.read('a', 'k', load)).toEqual(ready(7));
    expect([load.mock.calls.length, told.mock.calls.length]).toEqual([1, 1]);
  });
  it('return a blank with its reason, and `failed` for an invalid response', async () => {
    requests.read('a', 'gap', async () => unserved('wave'));
    requests.read('a', 'broken', broken);
    await settle();
    expect(requests.read('a', 'gap', broken)).toEqual(unserved('wave'));
    expect(requests.read('a', 'broken', broken)).toEqual(blank('failed'));
  });
  it('are sent at once, and while the time is dragged only for the hour where it stops', async () => {
    const load = vi.fn(async (hour: string) => hour);
    const read = (hour: string) => requests.read('hours', hour, async () => load(hour), HOUR);
    draw(() => requests.read('lines', '10', async () => 1, HOUR));
    await pass(40);
    draw(() => read('10'));
    await settle();
    expect(load.mock.calls).toEqual([['10']]);
    for (const hour of ['11', '12', '13']) {
      draw(() => read(hour));
      await pass(70);
    }
    await pass(200);
    expect(load.mock.calls).toEqual([['10'], ['13']]);
    expect(draw(() => [read('13'), read('11')])).toEqual([ready('13'), LOADING]);
  });
  it('are sent for everything on the screen, such as the open hour and the next one', async () => {
    const load = vi.fn(async () => 1);
    const read = (hour: string) => requests.read('hours', hour, load, HOUR);
    draw(() => read('10'));
    await pass(80);
    draw(() => [read('10'), read('11')]);
    await pass(200);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('return a neighbouring answer while the exact one is loading', async () => {
    requests.read('field', 'run|14|a', async () => 'a');
    requests.read('field', 'run|14|b', async () => 'b');
    await settle();
    expect(requests.latestLike('field', 'run|14|')).toEqual({ value: 'b' });
    expect(requests.latestLike('field', 'run|15|')).toBeNull();
  });
  it('peek returns cached readings without starting or retrying any request', async () => {
    const load = vi.fn(async () => 42);
    expect(requests.peek(() => requests.read('field', 'k', load), true)).toBe(LOADING);
    expect(requests.peek(() => requests.read('field', 'k', load), false)).toEqual(blank('offline'));
    expect(load).not.toHaveBeenCalled();

    requests.read('field', 'k', load);
    await settle();
    expect(requests.peek(() => requests.read('field', 'k', load), false)).toEqual(ready(42));
    expect(load).toHaveBeenCalledTimes(1);

    const fail = vi.fn(broken);
    requests.read('field', 'err', fail);
    await settle();
    await pass(3000);
    expect(requests.peek(() => requests.read('field', 'err', fail), true)).toEqual(blank('failed'));
    expect(fail).toHaveBeenCalledTimes(1);

    /* Stale cached offline failures downgrade to LOADING once online again, without starting a retry */
    let online = false;
    const offlineCache = new RequestCache(() => online);
    const offlineLoad = vi.fn(unheard);
    offlineCache.read('field', 'off', offlineLoad);
    await settle();
    expect(offlineCache.peek(() => offlineCache.read('field', 'off', offlineLoad), false)).toEqual(blank('offline'));
    online = true;
    expect(offlineCache.peek(() => offlineCache.read('field', 'off', offlineLoad), true)).toBe(LOADING);

    online = false;
    const partialLoad = vi.fn(async (_signal: AbortSignal, publish: (v: number) => void) => {
      publish(7);
      return unheard();
    });
    offlineCache.read('field', 'part', partialLoad);
    await settle();
    expect(offlineCache.peek(() => offlineCache.read('field', 'part', partialLoad), false)).toEqual(
      ready(7, blank('offline'))
    );
    online = true;
    expect(offlineCache.peek(() => offlineCache.read('field', 'part', partialLoad), true)).toEqual(ready(7, LOADING));
    expect([offlineLoad.mock.calls.length, partialLoad.mock.calls.length]).toEqual([1, 1]);
  });
  it('are limited in number per kind', async () => {
    const { calls, load } = byHand<number>();
    for (const key of ['1', '2', '3']) requests.read('a', key, load, { atOnce: 2 });
    await settle();
    expect(calls).toHaveLength(2);
    calls[0]!.fail();
    await settle();
    expect(calls).toHaveLength(3);
  });
});

it('wait while the queue of the client is full', async () => {
  const { fetch } = createForecastRequestScheduler({
    fetchImpl: () => new Promise(() => {}),
    maxActive: 1,
    maxQueued: 0
  });
  void fetch('https://api.test/first');
  let isFull = true;
  const read = () => requests.read('a', 'k', async () => (isFull ? (await fetch('https://api.test/next')).status : 7));
  read();
  await pass(1000);
  expect(read()).toBe(LOADING);
  isFull = false;
  await pass(250);
  expect(read()).toEqual(ready(7));
});

describe('an answer in parts', () => {
  it('is shown while the rest is loading', async () => {
    let more!: () => void;
    const load = async (_signal: AbortSignal, publish: (value: number) => void): Promise<number> => {
      publish(1);
      await new Promise<void>(done => {
        more = done;
      });
      return 2;
    };
    requests.read('a', 'k', load);
    await settle();
    expect(requests.read('a', 'k', load)).toEqual(ready(1, LOADING));
    more();
    await settle();
    expect(requests.read('a', 'k', load)).toEqual(ready(2));
  });
  it('keeps the loaded parts after a failure and continues from there', async () => {
    const seen: (number | null)[] = [];
    const load = async (_: AbortSignal, publish: (value: number) => void, before: number | null): Promise<number> => {
      seen.push(before);
      if (before !== null) return before + 1;
      publish(1);
      throw new Error('cut');
    };
    requests.read('a', 'k', load);
    await settle();
    expect(requests.read('a', 'k', load)).toEqual(ready(1, blank('failed')));
    requests.retry();
    expect(requests.read('a', 'k', load)).toEqual(ready(1, LOADING));
    await settle();
    expect([requests.read('a', 'k', load), seen]).toEqual([ready(2), [null, 1]]);
  });
});

describe('failed requests', () => {
  it('are repeated after a retry, and only those', async () => {
    const good = vi.fn(async () => 1);
    const bad = vi.fn(broken);
    requests.read('a', 'good', good);
    requests.read('a', 'bad', bad);
    await settle();
    requests.retry();
    requests.read('a', 'good', good);
    requests.read('a', 'bad', bad);
    await settle();
    expect([good.mock.calls.length, bad.mock.calls.length]).toEqual([1, 2]);
  });
  it('are repeated automatically while they are read, with increasing pauses', async () => {
    const load = vi.fn(broken);
    const read = () => requests.read('a', 'k', load);
    /* the screen is drawn after every change */
    requests.subscribe(read);
    read();
    const tries: number[] = [];
    for (const seconds of [1, 2, 3, 2, 12, 3]) {
      await pass(seconds * 1000);
      tries.push(load.mock.calls.length);
    }
    expect(tries).toEqual([1, 2, 2, 3, 3, 4]);
  });
  it('are not repeated if nobody reads them', async () => {
    const load = vi.fn(broken);
    requests.read('a', 'k', load);
    await pass(120_000);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

it('reports a programming error', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  const mistaken = async () => (JSON.parse('{}') as { values: number[] }).values.length;
  for (const key of ['1', '2', '3']) requests.read('a', key, mistaken);
  requests.read('a', 'busy', broken);
  await settle();
  expect([requests.read('a', '3', mistaken), said.mock.calls.length]).toEqual([blank('failed'), 3]);
});

it('says whether an answer is missing because the app is offline', async () => {
  let isOnline = true;
  const cache = new RequestCache(() => isOnline);
  for (const [key, load] of [
    ['weak', unheard],
    ['busy', broken]
  ] as const)
    cache.read('a', key, load);
  await settle();
  expect([cache.read('a', 'weak', unheard), cache.read('a', 'busy', broken)]).toEqual([
    blank('failed'),
    blank('failed')
  ]);
  isOnline = false;
  await pass(3000);
  cache.read('a', 'weak', unheard);
  cache.read('a', 'busy', broken);
  await settle();
  expect([cache.read('a', 'weak', unheard), cache.read('a', 'busy', broken)]).toEqual([
    blank('offline'),
    blank('failed')
  ]);
});

describe('the cache', () => {
  it('removes the oldest answers and releases their memory', async () => {
    const drop = vi.fn();
    for (const key of ['1', '2', '3']) {
      draw(() => requests.read('a', key, async () => key, { max: 2, release: drop }));
      await pass(2000);
    }
    expect(drop.mock.calls).toEqual([['1']]);
  });
  it('keeps all visible answers', async () => {
    const load = vi.fn(async () => 1);
    const readAll = () => Array.from({ length: 30 }, (_, i) => requests.read('a', String(i), load, { max: 5 }));
    draw(readAll);
    await settle();
    expect(draw(readAll).every(({ state }) => state === 'ready')).toBe(true);
    expect(load).toHaveBeenCalledTimes(30);
  });
  it('keeps them while a part of the page moves, or a timer reads', async () => {
    const { calls, load } = byHand<string>();
    draw(() => requests.read('a', 'page', load, { max: 1 }));
    for (let i = 0; i < 40; i++) {
      requests.read('a', 'a part that moves', load, { max: 1 });
      await pass(100);
    }
    requests.read('a', 'new', load, { max: 1 });
    await pass(300);
    expect(calls.map(({ signal }) => signal.aborted)).toEqual([false, false, false]);
  });
  it('makes room with what is not on the screen, and else with what the running draw has not read yet', async () => {
    const read = (key: string) => requests.read('a', key, async () => 1);
    const held = () => requests.held('a').map(([key]) => key);
    draw(() => read('old'));
    await settle();
    draw(() => [read('page'), read('map')]);
    await settle();
    /* the page is drawn, and the map is not yet */
    requests.beginDraw();
    read('page');
    await settle();
    requests.clearHidden(['a', 'b']);
    const first = held();
    requests.clearHidden(['a']);
    expect([first, held()]).toEqual([['map', 'page'], ['page']]);
  });
  it('cancels requests that nobody reads, and releases late answers', async () => {
    const drop = vi.fn();
    const { calls, load } = byHand<string>();
    draw(() => requests.read('a', 'old', load, { release: drop }));
    await settle();
    draw(() => requests.read('b', 'new', async () => 'now'));
    expect(calls[0]!.signal.aborted).toBe(true);
    calls[0]!.done('late');
    await settle();
    expect(drop.mock.calls).toEqual([['late']]);
    expect(requests.read('a', 'old', load)).toBe(LOADING);
  });
  it('keeps the requests of a draw until the next one is complete', async () => {
    const { calls, load } = byHand<string>();
    const isAborted = () => calls.map(({ signal }) => signal.aborted);
    draw(() => [requests.read('a', 'of the map', load), requests.read('a', 'old', load)]);
    await settle();
    requests.beginDraw();
    requests.read('a', 'of the page', load);
    /* a slow phone draws the map much later */
    await pass(3000);
    const before = isAborted();
    requests.read('a', 'of the map', load);
    requests.endDraw();
    expect([before, isAborted()]).toEqual([
      [false, false, false],
      [false, true, false]
    ]);
  });
});
describe('a series of reads', () => {
  it('has one time, however long it takes', async () => {
    let now = 0;
    const slow = new RequestCache(undefined, () => now);
    const load = vi.fn(async () => 1);
    slow.read('hours', 'the first', load, { ...HOUR, max: 1 });
    now += 2000;
    slow.read('hours', 'the last', load, { ...HOUR, max: 1 });
    await pass(200);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('prefetching a newer run', () => {
  let run = 'old';
  const under = (ask: () => void): void => {
    run = 'new';
    ask();
    run = 'old';
  };
  /** A request that depends on the run and can be repeated. */
  const read = (key: string, load: (signal: AbortSignal) => Promise<unknown>): unknown =>
    requests.read('a', `${run} ${key}`, load, { max: 1, repeat: () => read(key, load) });
  it('ends when all visible answers have loaded, and changes nothing until then', async () => {
    read('seen', async () => 1);
    await pass(2000);
    const { calls, load } = byHand<string>();
    draw(() => [read('1', load), read('2', load)]);
    await settle();
    calls.forEach(({ done }) => done('old'));
    await settle();
    let isWhole: boolean | null = null;
    void requests.prefetch(under).then(value => {
      isWhole = value;
    });
    await settle();
    /* answers that are no longer visible are not requested */
    expect(calls).toHaveLength(4);
    calls[2]!.done('new');
    await pass(3000);
    expect([isWhole, read('1', load), read('2', load)]).toEqual([null, ready('old'), ready('old')]);
    calls[3]!.done('new');
    await settle();
    expect([isWhole, calls.length]).toEqual([true, 4]);
  });
  it.each([10, 50, 100])('replays a shared read once per pass for %i visible cells', async count => {
    const load = vi.fn(async () => 1);
    let reads = 0;
    const repeat = () => {
      for (let cell = 0; cell < count; cell++) {
        reads++;
        requests.read('cells', run + cell, load, { repeat });
      }
    };
    draw(repeat);
    await settle();
    reads = 0;
    load.mockClear();
    expect(await requests.prefetch(under)).toBe(true);
    expect(reads).toBe(2 * count);
    expect(load).toHaveBeenCalledTimes(count);
  });
  it.each([
    [true, false],
    [false, true],
    [true, true]
  ])('checks every working member of one read (old failures %s and %s)', async (first, second) => {
    const both = () => {
      for (const [i, failed] of [first, second].entries())
        requests.read('cells', run + i, failed || run === 'new' ? broken : async () => 1, { repeat: both });
    };
    draw(both);
    await settle();
    expect(await requests.prefetch(under)).toBe(first && second);
  });
  it('keeps distinct callbacks even when the first one rereads the second key', async () => {
    const load = async () => 1;
    const second = vi.fn();
    const first = () => requests.read('a', 'second', load, { repeat: first });
    draw(() => {
      requests.read('a', 'first', load, { repeat: first });
      requests.read('a', 'second', load, { repeat: second });
    });
    await settle();
    expect(await requests.prefetch(under)).toBe(true);
    expect(second).toHaveBeenCalledOnce();
  });
  it('rechecks the visible set after a pan and releases the previous group', async () => {
    const { calls, load } = byHand<string>();
    const drop = vi.fn();
    const west = () =>
      requests.read('west', run, run === 'old' ? async () => 'old' : load, { repeat: west, release: drop });
    draw(west);
    await settle();
    const switching = requests.prefetch(under);
    await settle();
    draw(() => read('east', async () => run));
    requests.clearHidden(['west']);
    expect(drop).not.toHaveBeenCalled();
    calls[0]!.done('new');
    expect(await switching).toBe(true);
    expect(requests.held('a').map(([key]) => key)).toContain('new east');
    requests.clearHidden(['west']);
    expect(drop.mock.calls.flat().sort()).toEqual(['new', 'old']);
  });
  it('fails if an answer is missing that existed before', async () => {
    let isBroken = false;
    const load = async () => (isBroken ? broken() : 1);
    read('1', load);
    await settle();
    isBroken = true;
    expect(await requests.prefetch(under)).toBe(false);
  });
  it('ignores answers that were already missing', async () => {
    read('1', broken);
    read('2', async () => 2);
    await settle();
    expect(await requests.prefetch(under)).toBe(true);
  });
  it('ignores failures of answers that belong to no run, such as the ground', async () => {
    const marks = (): unknown => {
      requests.read('ground', 'tile', broken);
      return requests.read('hours', run, async () => run, { repeat: marks });
    };
    marks();
    await settle();
    marks();
    expect(await requests.prefetch(under)).toBe(true);
  });
  it('replaces the current answers', async () => {
    requests.read('run', 'gfs', async () => 'old');
    requests.replace('run', 'icon', 'new');
    await settle();
    requests.replace('run', 'gfs', 'new');
    await settle();
    expect(requests.held('run')).toEqual([['gfs', 'new']]);
  });
});
