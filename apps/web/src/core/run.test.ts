import { beforeEach, expect, it, vi } from 'vitest';
import { bareSpot, type Spot } from '@av/pilot';

vi.mock('./frames.ts', () => ({ render: () => {} }));
type Run = typeof import('./run.ts');
let run: Run;
let state: typeof import('./state.ts');
beforeEach(async () => {
  vi.resetModules();
  run = await import('./run.ts');
  state = await import('./state.ts');
});
const launch = (id: string): Spot => bareSpot({ id, name: id, area: '', lat: 47, lon: 11, kind: 'launch' });
const settled = (): Promise<void> => new Promise(done => setTimeout(done));

it('runs a command after its part has loaded', async () => {
  const done: string[] = [];
  const part = (name: string) => vi.fn(() => Promise.resolve(run.define({ [name]: arg => done.push(name + arg) })));
  const [near, all] = [part('near'), part('far')];
  run.defineLazy(['near'], near);
  run.defineRest(all);
  run.act('near:1');
  expect([done, run.isLoadingCommand()]).toEqual([[], true]);
  await settled();
  expect([done, all.mock.calls.length, run.isLoadingCommand()]).toEqual([['near1'], 0, false]);
  /* without an entry of its own */
  run.act('far:2');
  run.act('near:3');
  await settled();
  expect([done, run.isLoadingCommand()]).toEqual([['near1', 'near3', 'far2'], false]);
});
it.each([
  ['pane', { pane: 'route' }],
  ['page', { full: 'settings' }],
  ['launch', { site: launch('other') }]
] as const)('drops a command for a %s that is not open any more', async (_, change) => {
  const done: string[] = [];
  state.S.site = launch('own');
  run.defineRest(async () => run.define({ far: () => done.push('far') }));
  run.act('far');
  state.assign(state.S, change);
  await settled();
  expect([done, run.isLoadingCommand()]).toEqual([[], false]);
  run.act('far');
  expect(done).toEqual(['far']);
});
it('says that a part has not loaded, and tries again', async () => {
  const load = vi.fn(() => Promise.reject(new Error('offline')));
  run.defineRest(load);
  for (const calls of [1, 2]) {
    run.act('far');
    await settled();
    expect([load.mock.calls.length, state.S.message?.words]).toEqual([calls, 'Not loaded']);
  }
});
