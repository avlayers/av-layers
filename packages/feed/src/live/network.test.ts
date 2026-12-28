import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@av/client';
import { connectNetwork, isNoResponse, NoResponse } from './network.ts';

const API = 'https://api.test';
const RUN = `${API}/v1/models/gfs/runs/b`;
const TILE = `${RUN}/data/f001/wind/3`;
/** Answers as the server, the service worker, or a lost connection. */
const SERVER = async (): Promise<Response> => new Response('x', { status: 502 });
const PHONE = async (): Promise<Response> => new Response('x', { headers: { 'x-av-device': '1' } });
const NOWHERE = async (): Promise<Response> => new Response(null, { status: 404, headers: { 'x-av-miss': '1' } });
const SILENCE = async (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'));
/** Ends only when it is cancelled. */
const NEVER: typeof fetch = (_, init) =>
  new Promise((_done, fail) => {
    const { signal } = init!;
    signal!.addEventListener('abort', () => fail(signal!.reason as Error));
  });
function connect() {
  const onChange = vi.fn();
  const fetchImpl = vi.fn<typeof fetch>();
  const network = connectNetwork({ fetchImpl, api: API, onChange });
  const ask = async (answer: typeof fetch, url = `${API}/v1/catalog`, init?: RequestInit): Promise<unknown> => {
    fetchImpl.mockImplementationOnce(answer);
    return network.fetch(url, init).catch((error: unknown) => error);
  };
  return { ...network, onChange, ask };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('distinguishes a missing response from other errors', async () => {
  const silence = await connect().ask(SILENCE);
  expect([silence instanceof NoResponse, silence instanceof TypeError, isNoResponse(silence)]).toEqual([
    true,
    true,
    true
  ]);
  /* the client wraps the error of its last attempt */
  expect(isNoResponse(new Error('three tries', { cause: silence }))).toBe(true);
  expect(isNoResponse(new DOMException('No more bytes came', 'TimeoutError'))).toBe(true);
  expect(isNoResponse(new ApiError(408, 'deadline-exceeded', 'Request deadline exceeded'))).toBe(true);
  const others = [new TypeError("Cannot read properties of undefined (reading 'length')"), new Error('503'), 'cut'];
  expect(others.map(isNoResponse)).toEqual([false, false, false]);
});
it('passes on cancellation and every response of a server', async () => {
  const { ask, isOnline } = connect();
  const stopped = new DOMException('moved on', 'AbortError');
  for (let i = 0; i < 3; i++) expect(await ask(async () => Promise.reject(stopped as unknown as Error))).toBe(stopped);
  expect(isOnline()).toBe(true);
  const answer = await SERVER();
  expect(await ask(async () => answer)).toBe(answer);
});
it('is offline after three requests without a response, and online with the next response', async () => {
  const { ask, isOnline, onChange } = connect();
  await ask(SILENCE);
  await ask(async () => Promise.reject(new DOMException('No answer', 'TimeoutError') as unknown as Error));
  expect([isOnline(), onChange.mock.calls.length]).toEqual([true, 0]);
  await ask(SILENCE);
  await ask(SILENCE);
  expect([isOnline(), onChange.mock.calls.length]).toEqual([false, 1]);
  await ask(SERVER);
  expect([isOnline(), onChange.mock.calls.length]).toEqual([true, 2]);
});
it('does not take answers from the phone for a connection', async () => {
  const { ask, isOnline, missedTiles } = connect();
  for (const url of ['1', '2', '3'].map(tile => `${TILE}${tile}`)) {
    expect(await ask(NOWHERE, url)).toMatchObject({ status: 404 });
    expect(await ask(PHONE, url)).toMatchObject({ status: 200 });
  }
  expect([isOnline(), missedTiles()]).toEqual([false, 3]);
  /* only map tiles can be left out */
  expect(isNoResponse(await ask(NOWHERE, `${RUN}/samples`))).toBe(true);
  expect(missedTiles()).toBe(3);
});
it('knows whether the list of models is from the phone', async () => {
  const { ask, isListStored } = connect();
  const after = [];
  for (const [answer, url] of [
    [PHONE, undefined],
    [SERVER, RUN],
    [SERVER, undefined],
    [PHONE, RUN]
  ] as const) {
    await ask(answer, url);
    after.push(isListStored());
  }
  expect(after).toEqual([true, true, false, false]);
});
it('does not wait for the server for data of a run from the phone', async () => {
  vi.useFakeTimers();
  const { ask, setStored, missedTiles } = connect();
  setStored('b', true);
  const moved = new AbortController();
  const asked = [ask(NEVER, TILE), ask(NEVER, `${RUN}/profile`), ask(NEVER, TILE, { signal: moved.signal })];
  moved.abort('moved on');
  await vi.advanceTimersByTimeAsync(2000);
  const [tile, point, stopped] = await Promise.all(asked);
  expect([tile, isNoResponse(point), stopped]).toEqual([expect.objectContaining({ status: 404 }), true, 'moved on']);
  expect(missedTiles()).toBe(1);
  /* the data of another run, and of the same one once the server has answered with it */
  const done = vi.fn();
  void ask(async () => new Promise<Response>(() => {}), TILE.replace('/runs/b/', '/runs/c/')).then(done);
  setStored('b', false);
  void ask(async () => new Promise<Response>(() => {}), TILE).then(done);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(done).not.toHaveBeenCalled();
});
it('does not depend on other hosts', async () => {
  const { ask, isOnline } = connect();
  for (let i = 0; i < 4; i++) expect(isNoResponse(await ask(SILENCE, 'https://hills.test/9/272/180.webp'))).toBe(true);
  expect(isOnline()).toBe(true);
  for (let i = 0; i < 3; i++) await ask(SILENCE);
  await ask(SERVER, 'https://hills.test/9/272/180.webp');
  expect(isOnline()).toBe(false);
});
it('counts as online after a request to try again, until one more is lost', async () => {
  const { ask, isOnline, tryAgain } = connect();
  for (let i = 0; i < 6; i++) await ask(SILENCE);
  tryAgain();
  expect(isOnline()).toBe(true);
  await ask(SILENCE);
  expect(isOnline()).toBe(false);
});
it('is offline if the browser says so', () => {
  vi.stubGlobal('navigator', { onLine: false });
  expect(connect().isOnline()).toBe(false);
});
it('treats /xc/ x-av-miss and stored PATIENCE_MS aborts as 404 device misses without incrementing lostInARow', async () => {
  vi.useFakeTimers();
  const { ask, isOnline, setStored, missedTiles } = connect();
  setStored('b', true);
  const xcDetail = `${RUN}/xc/5/16/11`;
  for (let i = 0; i < 5; i++) {
    const res = await ask(NOWHERE, xcDetail);
    expect(res).toMatchObject({ status: 404 });
    expect((res as Response).headers.get('x-av-miss')).toBe('1');
  }
  const timedOut = ask(NEVER, xcDetail);
  await vi.advanceTimersByTimeAsync(2000);
  const res = await timedOut;
  expect(res).toMatchObject({ status: 404 });
  expect((res as Response).headers.get('x-av-miss')).toBe('1');
  expect(isOnline()).toBe(true);
  expect(missedTiles()).toBe(0);
});
