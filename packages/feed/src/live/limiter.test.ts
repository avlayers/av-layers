import { expect, it, vi } from 'vitest';
import { Limiter } from './limiter.ts';

const STAY = new AbortController().signal;
/** Logs the order in which loads start. */
function queue(max: number) {
  const turns = new Limiter(max);
  const got: string[] = [];
  const backs = new Map<string, () => void>();
  return {
    got,
    /** `seen`: the last time these requests were read. */
    async ask(seen: number, names: readonly string[], signal = STAY): Promise<void> {
      for (const name of names)
        void turns
          .take(signal, () => seen)
          .then(
            back => {
              got.push(name);
              backs.set(name, back);
            },
            () => got.push(`${name} left`)
          );
      await Promise.resolve();
    },
    async back(name: string): Promise<void> {
      backs.get(name)!();
      await new Promise(done => {
        setTimeout(done);
      });
    }
  };
}

it('starts the loads of the latest draw first, in their order', async () => {
  const { got, ask, back } = queue(2);
  await ask(0, ['a', 'b', 'c', 'd']);
  await ask(1000, ['x', 'y']);
  expect(got).toEqual(['a', 'b']);
  await back('a');
  await back('b');
  await back('x');
  expect(got).toEqual(['a', 'b', 'x', 'y', 'c']);
  /* releasing twice has no effect */
  await back('a');
  expect(got).toHaveLength(5);
});
it('skips cancelled loads', async () => {
  const { got, ask, back } = queue(1);
  const gone = new AbortController();
  await ask(0, ['a']);
  await ask(1000, ['b'], gone.signal);
  await ask(2000, ['c']);
  gone.abort();
  await back('a');
  expect(got).toEqual(['a', 'b left', 'c']);
  await back('c');
  await ask(3000, ['d']);
  expect(got.at(-1)).toBe('d');
});
it('rejects pre-aborted signals immediately without holding a slot or wedging waiters', async () => {
  const turns = new Limiter(1);
  const preAborted = new AbortController();
  const reason = new Error('already cancelled');
  preAborted.abort(reason);

  /* When a slot is free */
  await expect(turns.take(preAborted.signal, () => 0)).rejects.toBe(reason);
  /* Slot must still be free */
  const release = await turns.take(STAY, () => 1);
  /* When slots are full */
  await expect(turns.take(preAborted.signal, () => 2)).rejects.toBe(reason);
  /* Next valid waiter still proceeds cleanly */
  const next = turns.take(STAY, () => 3);
  release();
  const releaseNext = await next;
  releaseNext();
});
it('removes abort listeners once a waiting caller receives a slot', async () => {
  const turns = new Limiter(1);
  const hold = await turns.take(STAY, () => 0);
  const controller = new AbortController();
  const addSpy = vi.spyOn(controller.signal, 'addEventListener');
  const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

  const waiter = turns.take(controller.signal, () => 1);
  expect(addSpy).toHaveBeenCalledTimes(1);
  const [, listener, options] = addSpy.mock.calls[0]!;
  expect(options).toEqual({ once: true });

  hold();
  const release = await waiter;
  expect(removeSpy).toHaveBeenCalledWith('abort', listener);
  release();
});
