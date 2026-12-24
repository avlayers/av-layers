import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blank, LOADING, ready, unserved } from '../reading.ts';
import { createAsks, type Asks } from './asks.ts';

describe('questions to the outside', () => {
  let asks: Asks;
  let told: ReturnType<typeof vi.fn<() => void>>;
  beforeEach(() => {
    vi.useFakeTimers();
    asks = createAsks();
    told = vi.fn<() => void>();
    asks.subscribe(told);
    return () => {
      vi.useRealTimers();
    };
  });
  const settle = () => vi.advanceTimersByTimeAsync(20);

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
    asks.ask('a', 'broken', async () => {
      throw new Error('500');
    });
    await settle();
    expect(asks.ask('a', 'gap', async () => 1)).toEqual(unserved('landings'));
    expect(asks.ask('a', 'broken', async () => 1)).toEqual(blank('failed'));
  });
  it('are asked again after a retry, but only the failed ones', async () => {
    const good = vi.fn(async () => 1);
    const bad = vi.fn(async (): Promise<number> => {
      throw new Error('no');
    });
    asks.ask('a', 'good', good);
    asks.ask('a', 'bad', bad);
    await settle();
    asks.retry();
    asks.ask('a', 'good', good);
    asks.ask('a', 'bad', bad);
    expect([good.mock.calls.length, bad.mock.calls.length]).toEqual([1, 2]);
  });
  it('show what is there while the rest comes', async () => {
    let more!: () => void;
    asks.ask<number>('a', 'k', async (_signal, soFar) => {
      soFar(1);
      await new Promise<void>(done => {
        more = done;
      });
      return 2;
    });
    await settle();
    expect(asks.ask('a', 'k', async () => 0)).toEqual(ready(1));
    more();
    await settle();
    expect(asks.ask('a', 'k', async () => 0)).toEqual(ready(2));
  });
  it('keep a partial answer when the rest fails', async () => {
    asks.ask<number>('a', 'k', async (_signal, soFar) => {
      soFar(1);
      throw new Error('cut');
    });
    await settle();
    expect(asks.ask('a', 'k', async () => 0)).toEqual(ready(1));
    asks.retry();
    expect(asks.ask('a', 'k', async () => 2)).toBe(LOADING);
  });
  it('let the oldest answer go and free what it held', async () => {
    const drop = vi.fn();
    for (const key of ['1', '2', '3']) {
      asks.ask('a', key, async () => key, { most: 2, drop });
      await settle();
    }
    expect(drop.mock.calls).toEqual([['1']]);
  });
  it('stop a load nobody waits for any more, and free it if it still arrives', async () => {
    const drop = vi.fn();
    let signal: AbortSignal | null = null;
    let come!: () => void;
    asks.ask(
      'a',
      'old',
      async own => {
        signal = own;
        await new Promise<void>(done => {
          come = done;
        });
        return 'late';
      },
      { drop }
    );
    await vi.advanceTimersByTimeAsync(2000);
    asks.ask('a', 'new', async () => 'now', { drop });
    expect(signal!.aborted).toBe(true);
    come();
    await settle();
    expect(drop.mock.calls).toEqual([['late']]);
    expect(asks.ask('a', 'old', async () => 'again')).toBe(LOADING);
  });
  it('wait where a finger rests: hours it raced through are never loaded', async () => {
    const load = vi.fn(async () => 1);
    for (const hour of ['10', '11', '12', '13']) {
      asks.ask('hours', hour, load, { wait: 90 });
      await vi.advanceTimersByTimeAsync(70);
    }
    await vi.advanceTimersByTimeAsync(200);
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
    expect(asks.like('field', 'run|14|')).toEqual(ready('b'));
    expect(asks.like('field', 'run|15|')).toBeNull();
  });
  it('know a lost connection from a broken server', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    asks.ask('a', 'k', async () => {
      throw new TypeError('Failed to fetch');
    });
    await settle();
    expect([asks.ask('a', 'k', async () => 1), asks.online]).toEqual([blank('offline'), false]);
  });
});
