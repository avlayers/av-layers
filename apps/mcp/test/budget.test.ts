import { describe, expect, it, vi } from 'vitest';
import { flushSchedule, HOLD_MS, Ledger } from '../src/budget.ts';
import { memory } from './memory-storage.ts';

const day1 = Date.parse('2026-12-18T10:00:00Z'), day2 = Date.parse('2026-12-19T10:00:00Z');
const caps = { month: 100, day: 30, ipShare: 0.5 };

describe('Ledger', () => {
  it('holds a call\'s units up front, so calls at once cannot pass a cap together', async () => {
    const ledger = new Ledger(memory());
    const held = await ledger.reserve('a', caps, 10, day1);
    expect(held).toEqual({ hold: expect.any(String) });
    expect(await ledger.reserve('a', caps, 10, day1)).toEqual({ refused: 'caller' });
    await ledger.settle('a', 2, (held as { hold: string }).hold, day1);
    expect(await ledger.reserve('a', caps, 10, day1)).toHaveProperty('hold');
    expect(await ledger.reserve('b', caps, 10, day1)).toHaveProperty('hold');
    expect(await ledger.reserve('c', caps, 10, day1)).toEqual({ refused: 'day' });
    expect(await ledger.reserve('c', caps, 10, day2)).toHaveProperty('hold');
    // A day later the unsettled holds have lapsed: the month holds a's 2 and c's 10.
    expect(await ledger.reserve('d', { ...caps, month: 21 }, 10, day2)).toEqual({ refused: 'month' });
    expect(await ledger.reserve('d', { ...caps, month: 22 }, 10, day2)).toHaveProperty('hold');
  });

  it('gives back a hold whose call never settles, and charges a late settle only its spend', async () => {
    const storage = memory(), ledger = new Ledger(storage), tight = { month: 100, day: 100, ipShare: 0.1 };
    const lost = await ledger.reserve('a', tight, 10, day1) as { hold: string };
    expect(await ledger.reserve('a', tight, 10, day1 + 1000)).toEqual({ refused: 'caller' });
    expect(await ledger.reserve('a', tight, 10, day1 + HOLD_MS)).toHaveProperty('hold');
    await ledger.settle('a', 4, lost.hold, day1 + HOLD_MS + 1000);
    await ledger.flush();
    expect(await storage.get('m:2026-12')).toBe(4);
  });

  it('charges only what was spent when the hold was lost with an earlier memory', async () => {
    const storage = memory(), first = new Ledger(storage);
    const held = await first.reserve('a', caps, 10, day1) as { hold: string };
    // Evicted before a flush: the hold never reached storage.
    const second = new Ledger(storage);
    await second.settle('a', 3, held.hold, day1);
    await second.flush();
    expect(await storage.get('m:2026-12')).toBe(3);
  });

  it('never writes a hold, so a reset after a flush drops it too', async () => {
    const storage = memory(), first = new Ledger(storage);
    const held = await first.reserve('a', caps, 10, day1) as { hold: string };
    await first.flush();
    expect(await storage.get('m:2026-12')).toBe(0);
    // Same memory: the settle replaces the hold with the spend.
    await first.settle('a', 2, held.hold, day1);
    await first.flush();
    expect(await storage.get('m:2026-12')).toBe(2);
    const lost = await first.reserve('a', caps, 10, day1) as { hold: string };
    await first.flush();
    const second = new Ledger(storage);
    await second.settle('a', 3, lost.hold, day1);
    await second.flush();
    expect(await storage.get('m:2026-12')).toBe(5);
  });

  it('charges a call that settles after its UTC day ended to the month only', async () => {
    const storage = memory(), ledger = new Ledger(storage);
    const held = await ledger.reserve('a', caps, 10, day1) as { hold: string };
    await ledger.reserve('b', caps, 1, day2);
    await ledger.settle('a', 4, held.hold, day1);
    await ledger.flush();
    expect(storage.keys()).toEqual(['c:2026-12-19:b', 'd:2026-12-19', 'm:2026-12']);
    expect(await storage.get('m:2026-12')).toBe(4);
  });

  it('never prunes a later day than its own, when a fresh object first settles yesterday\'s call', async () => {
    const storage = memory(), first = new Ledger(storage);
    const late = await first.reserve('a', caps, 10, Date.parse('2026-12-18T23:59:59Z')) as { hold: string };
    const today = await first.reserve('b', caps, 3, day2) as { hold: string };
    await first.settle('b', 3, today.hold, day2);
    await first.flush();
    const second = new Ledger(storage);
    await second.settle('a', 2, late.hold, Date.parse('2026-12-18T23:59:59Z'));
    await second.flush();
    expect(await storage.get('d:2026-12-19')).toBe(3);
  });

  it('charges a reserve from a clock behind the ledger\'s day to that day', async () => {
    const storage = memory(), ledger = new Ledger(storage);
    await ledger.reserve('a', caps, 1, day2);
    const behind = await ledger.reserve('b', caps, 2, Date.parse('2026-12-18T23:59:58Z')) as { hold: string };
    await ledger.settle('b', 2, behind.hold, Date.parse('2026-12-18T23:59:58Z'));
    await ledger.flush();
    expect(storage.keys()).toEqual(['c:2026-12-19:a', 'c:2026-12-19:b', 'd:2026-12-19', 'm:2026-12']);
  });

  it('gives back a lapsed hold from a day already over to the month only', async () => {
    const storage = memory(), ledger = new Ledger(storage);
    await ledger.reserve('a', caps, 10, Date.parse('2026-12-18T23:58:00Z'));
    const b = await ledger.reserve('b', caps, 10, Date.parse('2026-12-19T00:00:01Z')) as { hold: string };
    await ledger.settle('b', 3, b.hold, Date.parse('2026-12-19T00:00:01Z'));
    await ledger.flush();
    await ledger.reserve('c', caps, 1, Date.parse('2026-12-19T00:04:00Z'));
    await ledger.flush();
    expect(storage.keys()).toEqual(['c:2026-12-19:b', 'c:2026-12-19:c', 'd:2026-12-19', 'm:2026-12']);
    expect(await storage.get('m:2026-12')).toBe(3);
  });

  it('prunes earlier days a page at a time, also past a page', async () => {
    const storage = memory();
    await storage.put(Object.fromEntries(Array.from({ length: 2500 }, (_, i) => [`c:2026-12-18:ip${i}`, 1])));
    const ledger = new Ledger(storage);
    await ledger.reserve('a', caps, 1, day2);
    await ledger.flush();
    expect(storage.keys()).toEqual(['c:2026-12-19:a', 'd:2026-12-19', 'm:2026-12']);
  });

  it('writes at most 128 keys a put and keeps a failed slice for the next flush', async () => {
    const storage = memory(), put = storage.put, sizes: number[] = [];
    let fail = true;
    storage.put = async entries => {
      sizes.push(Object.keys(entries).length);
      if (fail && sizes.length === 2) throw new Error('storage down');
      await put(entries);
    };
    const ledger = new Ledger(storage), wide = { month: 1e9, day: 1e9, ipShare: 1 };
    for (let caller = 0; caller < 200; caller++) await ledger.reserve(`ip${caller}`, wide, 1, day1);
    await expect(ledger.flush()).rejects.toThrow('storage down');
    expect(sizes).toEqual([128, 74]);
    fail = false;
    await ledger.flush();
    expect(sizes.slice(2)).toEqual([74]);
    expect(storage.keys()).toHaveLength(202);
  });

  it('writes nothing until it flushes, then prunes earlier days and keeps months', async () => {
    const storage = memory();
    let changes = 0;
    const ledger = new Ledger(storage, () => changes++);
    const first = await ledger.reserve('a', caps, 5, day1) as { hold: string };
    await ledger.settle('a', 5, first.hold, day1);
    expect([storage.keys(), changes]).toEqual([[], 2]);
    await ledger.flush();
    expect(storage.keys()).toEqual(['c:2026-12-18:a', 'd:2026-12-18', 'm:2026-12']);
    const second = await ledger.reserve('a', caps, 2, day2) as { hold: string };
    await ledger.settle('a', 2, second.hold, day2);
    await ledger.flush();
    expect(storage.keys()).toEqual(['c:2026-12-19:a', 'd:2026-12-19', 'm:2026-12']);
    expect(await storage.get('m:2026-12')).toBe(7);
    // A fresh object (after eviction) reads the flushed counts back.
    expect(await new Ledger(storage).reserve('a', { ...caps, month: 10 }, 5, day2)).toEqual({ refused: 'month' });
  });
});

describe('flushSchedule', () => {
  it('sets one alarm per flush, sets the next after it fires, and retries a failed set', async () => {
    const pending: Promise<unknown>[] = [], setAlarm = vi.fn(async (_at: number) => {});
    const schedule = flushSchedule(setAlarm, promise => pending.push(promise), 10_000);
    schedule.changed();
    schedule.changed();
    expect(setAlarm).toHaveBeenCalledTimes(1);
    schedule.fired();
    schedule.changed();
    expect(setAlarm).toHaveBeenCalledTimes(2);
    schedule.fired();
    setAlarm.mockRejectedValueOnce(new Error('storage busy'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    schedule.changed();
    await Promise.all(pending);
    schedule.changed();
    expect(setAlarm).toHaveBeenCalledTimes(4);
    vi.restoreAllMocks();
  });
});
