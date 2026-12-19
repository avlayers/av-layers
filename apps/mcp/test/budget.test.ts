import { describe, expect, it } from 'vitest';
import { Ledger } from '../src/budget.ts';
import { memory } from './memory-storage.ts';

const day1 = Date.parse('2026-12-18T10:00:00Z'), day2 = Date.parse('2026-12-19T10:00:00Z');
const caps = { month: 100, day: 30, ipShare: 0.5 };

describe('Ledger', () => {
  it('holds a call\'s units up front, so calls at once cannot pass a cap together', async () => {
    const ledger = new Ledger(memory());
    expect(await ledger.reserve('a', caps, 10, day1)).toBeNull();
    expect(await ledger.reserve('a', caps, 10, day1)).toBe('caller');
    await ledger.settle('a', -8, day1);
    expect(await ledger.reserve('a', caps, 10, day1)).toBeNull();
    expect(await ledger.reserve('b', caps, 10, day1)).toBeNull();
    expect(await ledger.reserve('c', caps, 10, day1)).toBe('day');
    expect(await ledger.reserve('c', caps, 10, day2)).toBeNull();
    expect(await ledger.reserve('d', { ...caps, month: 40 }, 10, day2)).toBe('month');
  });

  it('prunes earlier days on a new day\'s first charge and keeps months', async () => {
    const storage = memory(), ledger = new Ledger(storage);
    await ledger.reserve('a', caps, 5, day1);
    expect(storage.keys()).toEqual(['c:2026-12-18:a', 'd:2026-12-18', 'm:2026-12']);
    await ledger.reserve('a', caps, 2, day2);
    expect(storage.keys()).toEqual(['c:2026-12-19:a', 'd:2026-12-19', 'm:2026-12']);
    expect(await storage.get('m:2026-12')).toBe(7);
  });
});
