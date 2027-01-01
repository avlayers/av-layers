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
  const part = (name: 'zoom' | 'fade') =>
    vi.fn(() => Promise.resolve(run.define({ [name]: (arg: string) => done.push(name + arg) })));
  const [near, all] = [part('zoom'), part('fade')];
  run.defineLazy(['zoom'], near);
  run.defineRest(all);
  run.act('zoom:1');
  expect([done, run.isLoadingCommand()]).toEqual([[], true]);
  await settled();
  expect([done, all.mock.calls.length, run.isLoadingCommand()]).toEqual([['zoom1'], 0, false]);
  /* without an entry of its own */
  run.act('fade:2');
  run.act('zoom:3');
  await settled();
  expect([done, run.isLoadingCommand()]).toEqual([['zoom1', 'zoom3', 'fade2'], false]);
});
it.each([
  ['pane', { pane: 'route' }],
  ['page', { full: 'settings' }],
  ['launch', { site: launch('other') }]
] as const)('drops a command for a %s that is not open any more', async (_, change) => {
  const done: string[] = [];
  state.S.site = launch('own');
  run.defineRest(async () => run.define({ play: () => void done.push('play') }));
  run.act('play');
  state.assign(state.S, change);
  await settled();
  expect([done, run.isLoadingCommand()]).toEqual([[], false]);
  run.act('play');
  expect(done).toEqual(['play']);
});
it('says that a part has not loaded, and tries again', async () => {
  const load = vi.fn(() => Promise.reject(new Error('offline')));
  run.defineRest(load);
  for (const calls of [1, 2]) {
    run.act('play');
    await settled();
    expect([load.mock.calls.length, state.S.message?.words]).toEqual([calls, 'Not loaded']);
  }
});

it('distinguishes identical commands and ignores failures for a superseded visit', async () => {
  let fail!: (error: Error) => void;
  const first = new Promise<void>((_, reject) => {
    fail = reject;
  });
  const play = vi.fn();
  run.defineLazy(
    ['play'],
    vi
      .fn()
      .mockReturnValueOnce(first)
      .mockImplementationOnce(async () => run.define({ play }))
  );
  run.act('play');
  fail(new Error('offline'));
  run.act('play');
  await settled();
  expect(play).toHaveBeenCalledOnce();
  expect(state.S.message).toBeNull();
});
it.each(['back', 'layers'] as const)('cancels on %s even before the pane opens', async name => {
  const route = vi.fn();
  run.define({
    back() {},
    layers() {
      state.S.isPicking = !state.S.isPicking;
    }
  });
  run.defineLazy(['route'], async () => run.define({ route }));
  run.act('route');
  run.act(name);
  expect(run.isLoadingCommand()).toBe(false);
  await settled();
  expect(route).not.toHaveBeenCalled();
});
