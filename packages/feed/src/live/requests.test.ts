import { beforeEach, describe, expect, it, vi } from 'vitest';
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
/** A load that is answered by hand. */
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

describe('questions to the outside', () => {
  it('load once, say so, and tell everybody when the answer is there', async () => {
    const load = vi.fn(async () => 7);
    expect(requests.ask('a', 'k', load)).toBe(LOADING);
    requests.ask('a', 'k', load);
    await settle();
    expect(requests.ask('a', 'k', load)).toEqual(ready(7));
    expect([load.mock.calls.length, told.mock.calls.length]).toEqual([1, 1]);
  });
  it('pass a blank on with its reason, and call a broken answer failed', async () => {
    requests.ask('a', 'gap', async () => unserved('landings'));
    requests.ask('a', 'broken', broken);
    await settle();
    expect(requests.ask('a', 'gap', broken)).toEqual(unserved('landings'));
    expect(requests.ask('a', 'broken', broken)).toEqual(blank('failed'));
  });
  it('wait where a finger rests: hours it raced through are never loaded', async () => {
    const load = vi.fn(async () => 1);
    for (const hour of ['10', '11', '12', '13']) {
      requests.ask('hours', hour, load, { wait: 90 });
      await pass(70);
    }
    await pass(200);
    expect(load).toHaveBeenCalledTimes(1);
    expect([requests.ask('hours', '13', load, { wait: 90 }), requests.ask('hours', '10', load, { wait: 90 })]).toEqual([
      ready(1),
      LOADING
    ]);
  });
  it('offer a neighbour while the exact one loads', async () => {
    requests.ask('field', 'run|14|a', async () => 'a');
    requests.ask('field', 'run|14|b', async () => 'b');
    await settle();
    expect(requests.like('field', 'run|14|')).toEqual({ value: 'b' });
    expect(requests.like('field', 'run|15|')).toBeNull();
  });
  it('take turns where a kind has only so many', async () => {
    const { calls, load } = byHand<number>();
    for (const key of ['1', '2', '3']) requests.ask('a', key, load, { atOnce: 2 });
    await settle();
    expect(calls).toHaveLength(2);
    calls[0]!.fail();
    await settle();
    expect(calls).toHaveLength(3);
  });
});

describe('an answer in pieces', () => {
  it('shows what is there while the rest comes', async () => {
    let more!: () => void;
    const load = async (_signal: AbortSignal, soFar: (value: number) => void): Promise<number> => {
      soFar(1);
      await new Promise<void>(done => {
        more = done;
      });
      return 2;
    };
    requests.ask('a', 'k', load);
    await settle();
    expect(requests.ask('a', 'k', load)).toEqual(ready(1, LOADING));
    more();
    await settle();
    expect(requests.ask('a', 'k', load)).toEqual(ready(2));
  });
  it('keeps what came when the rest fails, and goes on from there', async () => {
    const seen: (number | null)[] = [];
    const load = async (_: AbortSignal, soFar: (value: number) => void, before: number | null): Promise<number> => {
      seen.push(before);
      if (before !== null) return before + 1;
      soFar(1);
      throw new Error('cut');
    };
    requests.ask('a', 'k', load);
    await settle();
    expect(requests.ask('a', 'k', load)).toEqual(ready(1, blank('failed')));
    requests.retry();
    expect(requests.ask('a', 'k', load)).toEqual(ready(1, LOADING));
    await settle();
    expect([requests.ask('a', 'k', load), seen]).toEqual([ready(2), [null, 1]]);
  });
});

describe('what failed', () => {
  it('is asked again after a retry, and nothing else is', async () => {
    const good = vi.fn(async () => 1);
    const bad = vi.fn(broken);
    requests.ask('a', 'good', good);
    requests.ask('a', 'bad', bad);
    await settle();
    requests.retry();
    requests.ask('a', 'good', good);
    requests.ask('a', 'bad', bad);
    await settle();
    expect([good.mock.calls.length, bad.mock.calls.length]).toEqual([1, 2]);
  });
  it('is asked again by itself while somebody looks at it, a little later each time', async () => {
    const load = vi.fn(broken);
    const read = () => requests.ask('a', 'k', load);
    /* the screen draws whenever an answer changed */
    requests.subscribe(read);
    read();
    const tries: number[] = [];
    for (const seconds of [1, 2, 3, 2, 12, 3]) {
      await pass(seconds * 1000);
      tries.push(load.mock.calls.length);
    }
    expect(tries).toEqual([1, 2, 2, 3, 3, 4]);
  });
  it('is left alone when nobody looks', async () => {
    const load = vi.fn(broken);
    requests.ask('a', 'k', load);
    await pass(120_000);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

it('tells of a mistake in the program, and takes it for no loss of signal', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  const mistaken = async () => (JSON.parse('{}') as { values: number[] }).values.length;
  for (const key of ['1', '2', '3']) requests.ask('a', key, mistaken);
  requests.ask('a', 'busy', broken);
  await settle();
  expect([requests.ask('a', '3', mistaken), requests.online, said.mock.calls.length]).toEqual([
    blank('failed'),
    true,
    3
  ]);
});

describe('the signal', () => {
  it('is gone when the phone says so', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    requests.ask('a', 'k', unheard);
    await settle();
    expect([requests.ask('a', 'k', unheard), requests.online]).toEqual([blank('offline'), false]);
  });
  it('is gone when nobody hears three questions in a row, and back with the first answer', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    for (const key of ['1', '2', '3']) {
      expect(requests.online).toBe(true);
      requests.ask('a', key, unheard);
      await settle();
    }
    expect([requests.online, requests.ask('a', '3', unheard)]).toEqual([false, blank('offline')]);
    requests.ask('a', '4', async () => 1);
    await settle();
    expect(requests.online).toBe(true);
  });
  it('is not judged by another host than that of the forecast', async () => {
    for (const key of ['1', '2', '3', '4']) requests.ask('hills', key, unheard, { aside: true });
    await settle();
    expect([requests.online, requests.ask('hills', '4', unheard, { aside: true })]).toEqual([true, blank('failed')]);
  });
  it('is there while a server answers, however badly', async () => {
    for (const key of ['1', '2', '3', '4']) requests.ask('a', key, broken);
    await settle();
    expect(requests.online).toBe(true);
  });
  it('is known from questions that were asked elsewhere', () => {
    requests.report(new Error('502'));
    expect(requests.online).toBe(true);
    requests.report(new NoResponse('Failed to fetch'));
    expect(requests.online).toBe(false);
    requests.report();
    expect(requests.online).toBe(true);
  });
});

describe('the memory for answers', () => {
  it('lets the oldest go and frees what it held', async () => {
    const drop = vi.fn();
    for (const key of ['1', '2', '3']) {
      requests.ask('a', key, async () => key, { most: 2, drop });
      await pass(2000);
    }
    expect(drop.mock.calls).toEqual([['1']]);
  });
  it('keeps all that is on the screen, however much that is', async () => {
    const load = vi.fn(async () => 1);
    const draw = () => Array.from({ length: 30 }, (_, i) => requests.ask('a', String(i), load, { most: 5 }));
    draw();
    await settle();
    expect(draw().every(({ state }) => state === 'ready')).toBe(true);
    expect(load).toHaveBeenCalledTimes(30);
  });
  it('makes room on demand, but not on the screen', async () => {
    const load = async () => 1;
    requests.ask('a', 'old', load);
    await pass(2000);
    requests.ask('a', 'new', load);
    await settle();
    expect([requests.clear(['a', 'b']), requests.held('a').map(([key]) => key), requests.clear(['a'])]).toEqual([
      true,
      ['new'],
      false
    ]);
  });
  it('stops a load nobody waits for any more, and frees it if it still arrives', async () => {
    const drop = vi.fn();
    const { calls, load } = byHand<string>();
    requests.ask('a', 'old', load, { drop });
    await pass(2000);
    requests.ask('a', 'new', async () => 'now', { drop });
    await settle();
    expect(calls[0]!.signal.aborted).toBe(true);
    calls[0]!.done('late');
    await settle();
    expect(drop.mock.calls).toEqual([['late']]);
    expect(requests.ask('a', 'old', load)).toBe(LOADING);
  });
  it('goes on with what the next draw still looks at, however long nothing was drawn', async () => {
    const { calls, load } = byHand<string>();
    requests.ask('a', 'old', load);
    await pass(5000);
    requests.ask('a', 'new', load);
    requests.ask('a', 'old', load);
    await settle();
    expect(calls.map(({ signal }) => signal.aborted)).toEqual([false, false]);
  });
});
describe('a draw', () => {
  it('asks everything at one moment, however long it takes', async () => {
    let now = 0;
    const slow = new RequestCache(() => now);
    const load = vi.fn(async () => 1);
    slow.ask('hours', 'the list', load, { wait: 90, most: 1 });
    now += 2000;
    slow.ask('hours', 'the map', load, { wait: 90, most: 1 });
    await pass(200);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('a rehearsal under a newer run', () => {
  let run = 'old';
  const under = (ask: () => void): void => {
    run = 'new';
    ask();
    run = 'old';
  };
  /** A question whose answer depends on the run, and that can be asked again. */
  const read = (key: string, load: (signal: AbortSignal) => Promise<unknown>): unknown =>
    requests.ask('a', `${run} ${key}`, load, { most: 1, again: () => read(key, load) });
  it('is over once all that is on the screen has come, and touches nothing until then', async () => {
    read('seen', async () => 1);
    await pass(2000);
    const { calls, load } = byHand<string>();
    read('1', load);
    read('2', load);
    await settle();
    calls.forEach(({ done }) => done('old'));
    await settle();
    let isWhole: boolean | null = null;
    void requests.prefetch(under).then(value => {
      isWhole = value;
    });
    await settle();
    /* what is no longer on the screen is not asked for */
    expect(calls).toHaveLength(4);
    calls[2]!.done('new');
    await pass(3000);
    expect([isWhole, read('1', load), read('2', load)]).toEqual([null, ready('old'), ready('old')]);
    calls[3]!.done('new');
    await settle();
    expect([isWhole, calls.length]).toEqual([true, 4]);
  });
  it('is no good when something is missing that was there before', async () => {
    let isBroken = false;
    const load = async () => (isBroken ? broken() : 1);
    read('1', load);
    await settle();
    isBroken = true;
    expect(await requests.prefetch(under)).toBe(false);
  });
  it('takes no harm from what was missing already', async () => {
    read('1', broken);
    read('2', async () => 2);
    await settle();
    expect(await requests.prefetch(under)).toBe(true);
  });
  it('makes the newer answer the one that counts', async () => {
    requests.ask('run', 'gfs', async () => 'old');
    requests.put('run', 'icon', 'new');
    await settle();
    requests.put('run', 'gfs', 'new');
    await settle();
    expect(requests.held('run')).toEqual([['gfs', 'new']]);
  });
});
