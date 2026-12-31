import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ready } from '../reading.ts';
import { RequestCache } from './requests.ts';

let requests: RequestCache;
beforeEach(() => {
  vi.useFakeTimers();
  requests = new RequestCache();
  return () => vi.useRealTimers();
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const settle = () => pass(20);
function draw(read: () => void) {
  requests.beginDraw();
  read();
  requests.endDraw();
}
function pendingLoads() {
  const calls: ((answer: string) => void)[] = [];
  const load = () => new Promise<string>(resolve => calls.push(resolve));
  return { calls, load };
}
const broken = async (): Promise<never> => {
  throw new Error('500');
};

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
    const { calls, load } = pendingLoads();
    draw(() => [read('1', load), read('2', load)]);
    await settle();
    calls.forEach(done => done('old'));
    await settle();
    let isWhole: boolean | null = null;
    void requests.prefetch(under).then(value => {
      isWhole = value;
    });
    await settle();
    /* answers that are no longer visible are not requested */
    expect(calls).toHaveLength(4);
    calls[2]!('new');
    await pass(3000);
    expect([isWhole, read('1', load), read('2', load)]).toEqual([null, ready('old'), ready('old')]);
    calls[3]!('new');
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
    const first = () => {
      requests.read('a', 'second', load, { repeat: first });
    };
    draw(() => {
      requests.read('a', 'first', load, { repeat: first });
      requests.read('a', 'second', load, { repeat: second });
    });
    await settle();
    expect(await requests.prefetch(under)).toBe(true);
    expect(second).toHaveBeenCalledOnce();
  });
  it('rechecks the visible set after a pan and releases the previous group', async () => {
    const { calls, load } = pendingLoads();
    const drop = vi.fn();
    const west = () => {
      requests.read('west', run, run === 'old' ? async () => 'old' : load, { repeat: west, release: drop });
    };
    draw(west);
    await settle();
    const switching = requests.prefetch(under);
    await settle();
    draw(() => {
      read('east', async () => run);
      requests.afterDraw(() => expect(requests.held('west', true)).toEqual([]));
    });
    requests.clearHidden(['west']);
    expect(drop).not.toHaveBeenCalled();
    calls[0]!('new');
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
