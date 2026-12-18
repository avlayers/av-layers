import { describe, expect, it } from 'vitest';
import { Ledger, type LedgerStorage } from '../src/budget.ts';

function memory(): LedgerStorage & { keys(): string[] } {
  const map = new Map<string, unknown>();
  return {
    keys: () => [...map.keys()].sort(),
    get: async <T>(key: string) => map.get(key) as T | undefined,
    put: async entries => { for (const [key, value] of Object.entries(entries)) map.set(key, value); },
    delete: async keys => keys.filter(key => map.delete(key)).length,
    list: async <T>({ prefix }: { prefix: string }) => new Map([...map].filter(([key]) => key.startsWith(prefix))) as Map<string, T>
  };
}

const day1 = Date.parse('2026-12-18T10:00:00Z'), day2 = Date.parse('2026-12-19T10:00:00Z');
const caps = { month: 100, day: 30, ipShare: 0.5 };

describe('Ledger', () => {
  it('refuses a caller past its share, then the day, then the month', async () => {
    const ledger = new Ledger(memory());
    expect(await ledger.check('a', caps, day1)).toBeNull();
    await ledger.settle('a', 15, day1);
    expect(await ledger.check('a', caps, day1)).toBe('caller');
    expect(await ledger.check('b', caps, day1)).toBeNull();
    await ledger.settle('b', 15, day1);
    expect(await ledger.check('c', caps, day1)).toBe('day');
    expect(await ledger.check('c', caps, day2)).toBeNull();
    expect(await ledger.check('c', { ...caps, month: 30 }, day2)).toBe('month');
  });

  it('prunes earlier days on a new day\'s first charge and keeps months', async () => {
    const storage = memory(), ledger = new Ledger(storage);
    await ledger.settle('a', 5, day1);
    await ledger.settle('a', 0, day2);
    expect(storage.keys()).toEqual(['c:2026-12-18:a', 'd:2026-12-18', 'm:2026-12']);
    await ledger.settle('a', 2, day2);
    expect(storage.keys()).toEqual(['c:2026-12-19:a', 'd:2026-12-19', 'm:2026-12']);
    expect(await storage.get('m:2026-12')).toBe(7);
  });
});
