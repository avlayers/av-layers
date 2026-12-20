import type { LedgerStorage } from '../src/budget.ts';

/** The ledger's storage in a Map, with its keys listed for assertions. */
export function memory(): LedgerStorage & { keys(): string[] } {
  const map = new Map<string, unknown>();
  return {
    keys: () => [...map.keys()].sort(),
    get: async <T>(key: string) => map.get(key) as T | undefined,
    put: async entries => { for (const [key, value] of Object.entries(entries)) map.set(key, value); },
    delete: async keys => keys.filter(key => map.delete(key)).length,
    list: async <T>({ prefix, limit, startAfter = '' }: { prefix: string; limit: number; startAfter?: string }) =>
      new Map([...map].filter(([key]) => key.startsWith(prefix) && key > startAfter).sort(([a], [b]) => a < b ? -1 : 1).slice(0, limit)) as Map<string, T>
  };
}
