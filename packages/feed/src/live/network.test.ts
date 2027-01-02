import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, ForecastCapacityError } from '@av/client';
import { connectNetwork, isNoResponse, isUnsent, NoResponse } from './network.ts';

const API = 'https://api.test';
const RUN = `${API}/v1/models/gfs/runs/b`;
const TILE = `${RUN}/data/f001/wind/3`;
/** Answers as the server, the service worker, or a lost connection. */
const SERVER = async (): Promise<Response> => new Response('x', { status: 502 });
const PHONE = async (): Promise<Response> => new Response('x', { headers: { 'x-av-device': '1' } });
const NOWHERE = async (): Promise<Response> => new Response(null, { status: 404, headers: { 'x-av-miss': '1' } });
const SILENCE = async (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'));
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
it('treats AbortError and queue-full ForecastCapacityError as unsent, not memory capacity', () => {
  const queueFull = new ForecastCapacityError('queue-full', 'Forecast request queue is full');
  expect(isUnsent(queueFull)).toBe(true);
  expect(isUnsent(new Error('wrapped', { cause: queueFull }))).toBe(true);
  expect(isUnsent(new DOMException('stopped', 'AbortError'))).toBe(true);
  expect(isUnsent(new ForecastCapacityError('capacity', 'Preparation budget exhausted'))).toBe(false);
  expect(isUnsent(new Error('queue is full'))).toBe(false);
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
it('turns lost responses for a run from the phone into missing tiles', async () => {
  const { ask, setStored, missedTiles } = connect();
  setStored('b', true);
  const moved = new AbortController();
  moved.abort('moved on');
  const [tile, point, stopped] = await Promise.all([
    ask(SILENCE, TILE),
    ask(SILENCE, `${RUN}/profile`),
    ask(async (_to, init) => Promise.reject(init!.signal!.reason as Error), TILE, { signal: moved.signal })
  ]);
  expect([tile, isNoResponse(point), stopped]).toEqual([expect.objectContaining({ status: 404 }), true, 'moved on']);
  expect(missedTiles()).toBe(1);
  /* the data of another run, and of the same one once the server has answered with it */
  expect(isNoResponse(await ask(SILENCE, TILE.replace('/runs/b/', '/runs/c/')))).toBe(true);
  setStored('b', false);
  expect(isNoResponse(await ask(SILENCE, TILE))).toBe(true);
  expect(missedTiles()).toBe(1);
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
it.each(['xc/5/16/11', 'launch-hours/a1/f12/133/90'])('treats %s as an optional tile on a device miss', async path => {
  const { ask, isOnline, setStored, missedTiles } = connect();
  setStored('b', true);
  const tile = `${RUN}/${path}`;
  for (let i = 0; i < 5; i++) {
    const res = await ask(NOWHERE, tile);
    expect(res).toMatchObject({ status: 404 });
    expect((res as Response).headers.get('x-av-miss')).toBe('1');
  }
  const res = await ask(SILENCE, tile);
  expect(res).toMatchObject({ status: 404 });
  expect((res as Response).headers.get('x-av-miss')).toBe('1');
  expect(isOnline()).toBe(true);
  expect(missedTiles()).toBe(0);
});
it('throws on a launch tile neither the phone nor the server has, without counting it against the connection', async () => {
  const { ask, isOnline, setStored, missedTiles } = connect();
  setStored('b', true);
  const tile = `${RUN}/launches/8/133/90`;
  for (const answer of [NOWHERE, NOWHERE, NOWHERE, SILENCE]) expect(await ask(answer, tile)).toBeInstanceOf(NoResponse);
  expect(isOnline()).toBe(true);
  expect(missedTiles()).toBe(0);
  for (let i = 0; i < 3; i++) await ask(NOWHERE, `${RUN}/points`);
  expect(isOnline()).toBe(false);
});

it('keeps point fallback online when three optional launch tiles time out together', async () => {
  const { ask, isOnline } = connect();
  const late = async () => {
    throw new DOMException('No answer', 'TimeoutError');
  };
  for (const path of ['launch-hours/catalog/f001/3', 'profile']) {
    await Promise.all([1, 2, 3].map(i => ask(late, `${RUN}/${path}/${i}`)));
    expect(isOnline()).toBe(path !== 'profile');
  }
});
