import { expect, it } from 'vitest';
import { isLost, overLine, Unheard } from './line.ts';

const failing = (error: Error) => overLine(async () => Promise.reject(error))('https://files.test/a');

it('tells silence from everything else that goes wrong', async () => {
  const silence = await failing(new TypeError('Failed to fetch')).catch((error: unknown) => error);
  expect([silence instanceof Unheard, silence instanceof TypeError, isLost(silence)]).toEqual([true, true, true]);
  /* the client wraps what it gives up on */
  expect(isLost(new Error('three tries', { cause: silence }))).toBe(true);
  expect(isLost(new DOMException('No more bytes came', 'TimeoutError'))).toBe(true);
  expect(isLost(new Error('Request deadline exceeded'))).toBe(true);
  const others = [new TypeError("Cannot read properties of undefined (reading 'length')"), new Error('503'), 'cut'];
  expect(others.map(isLost)).toEqual([false, false, false]);
});
it('passes on the wish to stop, and every answer', async () => {
  const stopped = new DOMException('moved on', 'AbortError');
  await expect(failing(stopped as unknown as Error)).rejects.toBe(stopped);
  const answer = new Response('x', { status: 502 });
  expect(await overLine(async () => answer)('https://files.test/a')).toBe(answer);
});
