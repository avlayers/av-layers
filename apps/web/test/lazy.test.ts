// @vitest-environment happy-dom
/** Commands that may run before their part is loaded: each is defined by the part that `app.ts` loads for it. */
import { expect, it, vi } from 'vitest';

type Run = typeof import('../src/core/run.ts');
const { lazy, defined } = vi.hoisted(() => ({
  lazy: [] as { readonly names: readonly string[]; readonly load: () => Promise<unknown> }[],
  defined: new Set<string>()
}));
vi.mock('../src/core/run.ts', async (original: () => Promise<Run>): Promise<Run> => {
  const own = await original();
  return {
    ...own,
    define(more) {
      for (const name of Object.keys(more)) defined.add(name);
      own.define(more);
    },
    defineLazy: (names, load) => void lazy.push({ names, load })
  };
});

it('loads the part that defines the command', async () => {
  await import('../src/app.ts');
  expect(lazy.length).toBeGreaterThan(5);
  for (const { names, load } of lazy) {
    await load();
    expect(names.filter(name => !defined.has(name))).toEqual([]);
  }
});
