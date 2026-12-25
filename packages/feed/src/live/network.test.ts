import { expect, it } from 'vitest';
import { checkedFetch, isNoResponse, NoResponse } from './network.ts';

const failing = (error: Error) => checkedFetch(async () => Promise.reject(error))('https://files.test/a');

it('distinguishes a missing response from other errors', async () => {
  const silence = await failing(new TypeError('Failed to fetch')).catch((error: unknown) => error);
  expect([silence instanceof NoResponse, silence instanceof TypeError, isNoResponse(silence)]).toEqual([
    true,
    true,
    true
  ]);
  /* the client wraps the error of its last attempt */
  expect(isNoResponse(new Error('three tries', { cause: silence }))).toBe(true);
  expect(isNoResponse(new DOMException('No more bytes came', 'TimeoutError'))).toBe(true);
  expect(isNoResponse(new Error('Request deadline exceeded'))).toBe(true);
  const others = [new TypeError("Cannot read properties of undefined (reading 'length')"), new Error('503'), 'cut'];
  expect(others.map(isNoResponse)).toEqual([false, false, false]);
});
it('passes on cancellation and every response', async () => {
  const stopped = new DOMException('moved on', 'AbortError');
  await expect(failing(stopped as unknown as Error)).rejects.toBe(stopped);
  const answer = new Response('x', { status: 502 });
  expect(await checkedFetch(async () => answer)('https://files.test/a')).toBe(answer);
});
