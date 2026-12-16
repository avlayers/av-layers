import { expect, it, vi } from 'vitest';
import { readBoundedBody } from './http-body.js';

const invalid = (reason: string) => new Error(reason);
/** A body of `chunks`, recording whether the reader cancelled it. */
function body(chunks: number[], headers: Record<string, string> = {}, open = false) {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { for (const size of chunks) controller.enqueue(new Uint8Array(size).fill(1)); if (!open) controller.close(); }, cancel
  });
  return { response: new Response(stream, { headers }), cancel };
}

it.each([
  ['a declared length over the limit', body([4], { 'content-length': '9' }), undefined, 'oversized'],
  ['a malformed declared length', body([4], { 'content-length': '4x' }), undefined, 'oversized'],
  ['a declared length the stream outgrows', body([4, 4], { 'content-length': '4' }, true), undefined, 'oversized'],
  ['a streamed body over the limit', body([5, 4], {}, true), undefined, 'oversized'],
  ['a body shorter than its exact length', body([3]), 4, 'truncated'],
  ['an empty body', body([]), undefined, 'missing']
] as const)('rejects %s', async (_, { response, cancel }, exactLength, reason) => {
  await expect(readBoundedBody(response, 6, invalid, undefined, exactLength)).rejects.toThrow(reason);
  // An oversized body is cancelled unread; a short one was read to its end.
  if (reason === 'oversized') expect(cancel).toHaveBeenCalled();
});

it('rejects a response without a body', async () => {
  await expect(readBoundedBody(new Response(null), 8, invalid)).rejects.toThrow('missing');
});

it('reads a body within the limit into one buffer, chunk by chunk', async () => {
  const seen: number[] = [], { response } = body([3, 5], { 'content-length': '8' });
  expect([...await readBoundedBody(response, 8, invalid, undefined, 8, chunk => seen.push(chunk.byteLength))]).toEqual(Array(8).fill(1));
  expect(seen).toEqual([3, 5]);
});

it('cancels a stalled body when the caller aborts', async () => {
  const controller = new AbortController(), { response, cancel } = body([2], {}, true);
  const read = readBoundedBody(response, 8, invalid, controller.signal);
  controller.abort(new Error('stop'));
  await expect(read).rejects.toThrow('stop');
  expect(cancel).toHaveBeenCalled();
});
