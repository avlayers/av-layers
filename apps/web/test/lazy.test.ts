// @vitest-environment happy-dom
/** Commands that may run before their part is loaded: each is defined by the part that `app.ts` loads for it. */
import { expect, it, vi } from 'vitest';

type Run = typeof import('../src/core/run.ts');
type Panes = typeof import('../src/parts/panes.ts');
const { lazy, defined, panes } = vi.hoisted(() => ({
  panes: [] as string[],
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

vi.mock('../src/parts/panes.ts', async (original: () => Promise<Panes>): Promise<Panes> => {
  const own = await original();
  return {
    ...own,
    registerPanes(parts) {
      panes.push(...Object.keys(parts));
      own.registerPanes(parts);
    }
  };
});

it('loads the part that defines the command', async () => {
  await import('../src/app.ts');
  /* a launch opens by its id, and the layers are part of the first bundle */
  const opened = panes.filter(name => name !== 'launch' && !defined.has(name));
  expect(lazy.flatMap(({ names }) => names)).toEqual(expect.arrayContaining(opened));
  expect(opened.length).toBeGreaterThan(3);
  for (const { names, load } of lazy) {
    await load();
    expect(names.filter(name => !defined.has(name))).toEqual([]);
  }
});
