import { expect, it } from 'vitest';
import { Limiter } from './limiter.ts';

const STAY = new AbortController().signal;
/** Takes turns, and writes down who got one, in order. */
function queue(most: number) {
  const turns = new Limiter(most);
  const got: string[] = [];
  const backs = new Map<string, () => void>();
  return {
    got,
    /** `seen`: when somebody last looked at what these ask for. */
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

it('lets the newest draw go first, and keeps the order inside a draw', async () => {
  const { got, ask, back } = queue(2);
  await ask(0, ['a', 'b', 'c', 'd']);
  await ask(1000, ['x', 'y']);
  expect(got).toEqual(['a', 'b']);
  await back('a');
  await back('b');
  await back('x');
  expect(got).toEqual(['a', 'b', 'x', 'y', 'c']);
  /* one turn is given back once, however often somebody says so */
  await back('a');
  expect(got).toHaveLength(5);
});
it('forgets who stopped waiting, and keeps the turn for the next one', async () => {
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
