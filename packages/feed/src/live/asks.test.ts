import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blank, LOADING, ready, unserved } from '../reading.ts';
import { Asks } from './asks.ts';
import { Unheard } from './line.ts';

let asks: Asks;
let told: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
  vi.useFakeTimers();
  asks = new Asks();
  told = vi.fn<() => void>();
  asks.subscribe(told);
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
  throw new Unheard('Failed to fetch');
};

describe('questions to the outside', () => {
  it('load once, say so, and tell everybody when the answer is there', async () => {
    const load = vi.fn(async () => 7);
    expect(asks.ask('a', 'k', load)).toBe(LOADING);
    asks.ask('a', 'k', load);
    await settle();
    expect(asks.ask('a', 'k', load)).toEqual(ready(7));
    expect([load.mock.calls.length, told.mock.calls.length]).toEqual([1, 1]);
  });
  it('pass a blank on with its reason, and call a broken answer failed', async () => {
    asks.ask('a', 'gap', async () => unserved('landings'));
    asks.ask('a', 'broken', broken);
    await settle();
    expect(asks.ask('a', 'gap', broken)).toEqual(unserved('landings'));
    expect(asks.ask('a', 'broken', broken)).toEqual(blank('failed'));
  });
  it('wait where a finger rests: hours it raced through are never loaded', async () => {
    const load = vi.fn(async () => 1);
    for (const hour of ['10', '11', '12', '13']) {
      asks.ask('hours', hour, load, { wait: 90 });
      await pass(70);
    }
    await pass(200);
    expect(load).toHaveBeenCalledTimes(1);
    expect([asks.ask('hours', '13', load, { wait: 90 }), asks.ask('hours', '10', load, { wait: 90 })]).toEqual([
      ready(1),
      LOADING
    ]);
  });
  it('offer a neighbour while the exact one loads', async () => {
    asks.ask('field', 'run|14|a', async () => 'a');
    asks.ask('field', 'run|14|b', async () => 'b');
    await settle();
    expect(asks.like('field', 'run|14|')).toEqual({ value: 'b' });
    expect(asks.like('field', 'run|15|')).toBeNull();
  });
  it('take turns where a kind has only so many', async () => {
    const { calls, load } = byHand<number>();
    for (const key of ['1', '2', '3']) asks.ask('a', key, load, { atOnce: 2 });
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
    asks.ask('a', 'k', load);
    await settle();
    expect(asks.ask('a', 'k', load)).toEqual(ready(1, LOADING));
    more();
    await settle();
    expect(asks.ask('a', 'k', load)).toEqual(ready(2));
  });
  it('keeps what came when the rest fails, and goes on from there', async () => {
    const seen: (number | null)[] = [];
    const load = async (_: AbortSignal, soFar: (value: number) => void, before: number | null): Promise<number> => {
      seen.push(before);
      if (before !== null) return before + 1;
      soFar(1);
      throw new Error('cut');
    };
    asks.ask('a', 'k', load);
    await settle();
    expect(asks.ask('a', 'k', load)).toEqual(ready(1, blank('failed')));
    asks.retry();
    expect(asks.ask('a', 'k', load)).toEqual(ready(1, LOADING));
    await settle();
    expect([asks.ask('a', 'k', load), seen]).toEqual([ready(2), [null, 1]]);
  });
});

describe('what failed', () => {
  it('is asked again after a retry, and nothing else is', async () => {
    const good = vi.fn(async () => 1);
    const bad = vi.fn(broken);
    asks.ask('a', 'good', good);
    asks.ask('a', 'bad', bad);
    await settle();
    asks.retry();
    asks.ask('a', 'good', good);
    asks.ask('a', 'bad', bad);
    await settle();
    expect([good.mock.calls.length, bad.mock.calls.length]).toEqual([1, 2]);
  });
  it('is asked again by itself while somebody looks at it, a little later each time', async () => {
    const load = vi.fn(broken);
    const look = () => asks.ask('a', 'k', load);
    /* the screen draws whenever an answer changed */
    asks.subscribe(look);
    look();
    const tries: number[] = [];
    for (const seconds of [1, 2, 3, 2, 12, 3]) {
      await pass(seconds * 1000);
      tries.push(load.mock.calls.length);
    }
    expect(tries).toEqual([1, 2, 2, 3, 3, 4]);
  });
  it('is left alone when nobody looks', async () => {
    const load = vi.fn(broken);
    asks.ask('a', 'k', load);
    await pass(120_000);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

it('tells of a mistake in the program, and takes it for no loss of signal', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  const mistaken = async () => (JSON.parse('{}') as { values: number[] }).values.length;
  for (const key of ['1', '2', '3']) asks.ask('a', key, mistaken);
  asks.ask('a', 'busy', broken);
  await settle();
  expect([asks.ask('a', '3', mistaken), asks.online, said.mock.calls.length]).toEqual([blank('failed'), true, 3]);
});

describe('the signal', () => {
  it('is gone when the phone says so', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    asks.ask('a', 'k', unheard);
    await settle();
    expect([asks.ask('a', 'k', unheard), asks.online]).toEqual([blank('offline'), false]);
  });
  it('is gone when nobody hears three questions in a row, and back with the first answer', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    for (const key of ['1', '2', '3']) {
      expect(asks.online).toBe(true);
      asks.ask('a', key, unheard);
      await settle();
    }
    expect([asks.online, asks.ask('a', '3', unheard)]).toEqual([false, blank('offline')]);
    asks.ask('a', '4', async () => 1);
    await settle();
    expect(asks.online).toBe(true);
  });
  it('is not judged by another host than that of the forecast', async () => {
    for (const key of ['1', '2', '3', '4']) asks.ask('hills', key, unheard, { aside: true });
    await settle();
    expect([asks.online, asks.ask('hills', '4', unheard, { aside: true })]).toEqual([true, blank('failed')]);
  });
  it('is there while a server answers, however badly', async () => {
    for (const key of ['1', '2', '3', '4']) asks.ask('a', key, broken);
    await settle();
    expect(asks.online).toBe(true);
  });
  it('is known from questions that were asked elsewhere', () => {
    asks.report(new Error('502'));
    expect(asks.online).toBe(true);
    asks.report(new Unheard('Failed to fetch'));
    expect(asks.online).toBe(false);
    asks.report();
    expect(asks.online).toBe(true);
  });
});

describe('the memory for answers', () => {
  it('lets the oldest go and frees what it held', async () => {
    const drop = vi.fn();
    for (const key of ['1', '2', '3']) {
      asks.ask('a', key, async () => key, { most: 2, drop });
      await pass(2000);
    }
    expect(drop.mock.calls).toEqual([['1']]);
  });
  it('keeps all that is on the screen, however much that is', async () => {
    const load = vi.fn(async () => 1);
    const draw = () => Array.from({ length: 30 }, (_, i) => asks.ask('a', String(i), load, { most: 5 }));
    draw();
    await settle();
    expect(draw().every(({ state }) => state === 'ready')).toBe(true);
    expect(load).toHaveBeenCalledTimes(30);
  });
  it('makes room on demand, but not on the screen', async () => {
    const load = async () => 1;
    asks.ask('a', 'old', load);
    await pass(2000);
    asks.ask('a', 'new', load);
    await settle();
    expect([asks.clear(['a', 'b']), asks.held('a').map(([key]) => key), asks.clear(['a'])]).toEqual([
      true,
      ['new'],
      false
    ]);
  });
  it('stops a load nobody waits for any more, and frees it if it still arrives', async () => {
    const drop = vi.fn();
    const { calls, load } = byHand<string>();
    asks.ask('a', 'old', load, { drop });
    await pass(2000);
    asks.ask('a', 'new', async () => 'now', { drop });
    await settle();
    expect(calls[0]!.signal.aborted).toBe(true);
    calls[0]!.done('late');
    await settle();
    expect(drop.mock.calls).toEqual([['late']]);
    expect(asks.ask('a', 'old', load)).toBe(LOADING);
  });
  it('goes on with what the next draw still looks at, however long nothing was drawn', async () => {
    const { calls, load } = byHand<string>();
    asks.ask('a', 'old', load);
    await pass(5000);
    asks.ask('a', 'new', load);
    asks.ask('a', 'old', load);
    await settle();
    expect(calls.map(({ signal }) => signal.aborted)).toEqual([false, false]);
  });
});
describe('a draw', () => {
  it('asks everything at one moment, however long it takes', async () => {
    let now = 0;
    const slow = new Asks(() => now);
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
  const look = (key: string, load: (signal: AbortSignal) => Promise<unknown>): unknown =>
    asks.ask('a', `${run} ${key}`, load, { most: 1, again: () => look(key, load) });
  it('is over once all that is on the screen has come, and touches nothing until then', async () => {
    look('seen', async () => 1);
    await pass(2000);
    const { calls, load } = byHand<string>();
    look('1', load);
    look('2', load);
    await settle();
    calls.forEach(({ done }) => done('old'));
    await settle();
    let isWhole: boolean | null = null;
    void asks.rehearse(under).then(value => {
      isWhole = value;
    });
    await settle();
    /* what is no longer on the screen is not asked for */
    expect(calls).toHaveLength(4);
    calls[2]!.done('new');
    await pass(3000);
    expect([isWhole, look('1', load), look('2', load)]).toEqual([null, ready('old'), ready('old')]);
    calls[3]!.done('new');
    await settle();
    expect([isWhole, calls.length]).toEqual([true, 4]);
  });
  it('is no good when something is missing that was there before', async () => {
    let isBroken = false;
    const load = async () => (isBroken ? broken() : 1);
    look('1', load);
    await settle();
    isBroken = true;
    expect(await asks.rehearse(under)).toBe(false);
  });
  it('takes no harm from what was missing already', async () => {
    look('1', broken);
    look('2', async () => 2);
    await settle();
    expect(await asks.rehearse(under)).toBe(true);
  });
  it('makes the newer answer the one that counts', async () => {
    asks.ask('run', 'gfs', async () => 'old');
    asks.put('run', 'icon', 'new');
    await settle();
    asks.put('run', 'gfs', 'new');
    await settle();
    expect(asks.held('run')).toEqual([['gfs', 'new']]);
  });
});
