import { expect, it } from 'vitest';
import { gzipOnSend } from '../src/http';

it('marks a 200 body for gzip and drops the plain length', () => {
  const res = gzipOnSend(new Response(new Uint8Array(8), { headers: { 'content-length': '8', vary: 'Origin' } }));
  expect(res.headers.get('content-encoding')).toBe('gzip');
  expect(res.headers.has('content-length')).toBe(false);
  expect(res.headers.get('vary')).toBe('Origin, Accept-Encoding');
});

it('leaves bodiless and non-200 responses alone', () => {
  for (const res of [new Response(null, { status: 304 }), new Response(null), new Response('x', { status: 404 })]) {
    expect(gzipOnSend(res).headers.has('content-encoding')).toBe(false);
  }
});
