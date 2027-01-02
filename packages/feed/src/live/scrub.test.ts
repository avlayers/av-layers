/** Map reads during manual timeline drags. */
import { beforeEach, expect, it, vi } from 'vitest';
import { evenly, mapSourceWith } from '../../test/mapsource.ts';
import { LOADING, ready } from '../reading.ts';
import { fieldAt } from './maps/fields.ts';
import { windAtHeight, windsOver } from './maps/winds.ts';
import { DELAY_MS, RequestCache } from './requests.ts';

let online: boolean;
let requests: RequestCache;
const told = vi.fn();
const load = vi.fn(async () => 6);
const map = (key: string) => requests.read('field', key, load, { wait: DELAY_MS, blend: true });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
beforeEach(() => {
  vi.useFakeTimers();
  online = true;
  requests = new RequestCache(() => online);
  requests.subscribe(told);
  told.mockClear();
  load.mockClear();
  return () => {
    requests.dispose();
    vi.useRealTimers();
  };
});
function draw<T>(hour: number | undefined, read: () => T): T {
  requests.beginDraw(hour);
  const answer = read();
  requests.endDraw();
  return answer;
}

it('keeps warm and in-flight answers while cold map reads wait for a pause at the selection', async () => {
  const wind = vi.fn();
  const visible = () =>
    requests.read('wind', 'a', (signal, publish) => {
      publish(2);
      return new Promise<number>(() => signal.addEventListener('abort', wind));
    });
  const other = vi.fn(async () => 1);
  draw(10, () => [visible(), map('a')]);
  await pass(60);
  expect(draw(11, () => [visible(), map('a'), map('b')])).toEqual([ready(2, LOADING), ready(6), LOADING]);
  await pass(60);
  draw(12, () => {
    visible();
    map('b'); /* the blend still needs the previous hour */
    requests.read('wind', 'c', load, { blend: true });
    requests.read('hours', 'c', other);
  });
  await pass(60);
  expect(wind).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(1);
  expect(other).toHaveBeenCalledTimes(1);
  told.mockClear();
  draw(12, () => map('b'));
  await pass(35);
  expect(told).toHaveBeenCalledTimes(1);
  draw(12, () => map('b'));
  await pass(1);
  expect(load).toHaveBeenCalledTimes(2);
});

it.each(['release', 'cancel', 'offline', 'dispose'])('ends the crossing on %s', async stop => {
  draw(10, () => map('a'));
  await pass(50);
  draw(11, () => map('b'));
  await pass(10);
  expect(requests.isLoadingVisible()).toBe(true);
  if (stop === 'dispose') requests.dispose();
  else if (stop === 'offline') {
    online = false;
    draw(11, () => map('b'));
  } else draw(undefined, () => map(stop === 'release' ? 'b' : 'a'));
  await pass(5);
  const expected = stop === 'release' || stop === 'offline' ? 2 : 1;
  expect(load).toHaveBeenCalledTimes(expected);
  expect(requests.isLoadingVisible()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  told.mockClear();
  await pass(120);
  expect(told).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(expected);
});

it('keeps slow steps immediate and warm reversals quiet', async () => {
  draw(10, () => map('a'));
  await pass(DELAY_MS);
  draw(11, () => map('b'));
  await pass(20);
  expect(load).toHaveBeenCalledTimes(2);
  expect(draw(10, () => map('a'))).toEqual(ready(6));
  expect(requests.isLoadingVisible()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('loads glide area wind while the map wind and colour layer wait', async () => {
  const source = mapSourceWith({ ground: 400, wind: () => [4, 0], layers: { 'thermal-velocity': evenly(2) } });
  const { maps } = source;
  const box = [195_000, 129_000, 196_000, 130_000] as const;
  const choice = { model: null };
  const read = () => [
    windsOver(maps, 0, box, choice).state,
    windAtHeight(maps, { kind: 'surface' }, 0, { box, step: 0 }, choice).state,
    fieldAt(maps, 'climb', 0, { box, step: 0 }, choice).state
  ];
  source.requests.beginDraw(10);
  source.requests.endDraw();
  await pass(60);
  source.requests.beginDraw(11);
  read();
  source.requests.endDraw();
  await pass(10);
  expect(read()).toEqual(['ready', 'loading', 'loading']);
  source.requests.dispose();
});

it('starts both visible endpoints now while a secondary overlay still waits', async () => {
  const shown = vi.fn(async () => 1);
  const endpoint = (hour: number) => requests.read('field', String(hour), shown, { blend: true, wait: 0 });
  draw(9, () => map('prior'));
  await pass(30);
  draw(10, () => [endpoint(10), endpoint(11), map('rain')]);
  await pass(1);
  expect(shown).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledOnce();
  expect(draw(10, () => [endpoint(10), endpoint(11)])).toEqual([ready(1), ready(1)]);
  await pass(DELAY_MS);
  expect(load).toHaveBeenCalledOnce();
});
