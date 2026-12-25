import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WindDataCache, type ApiClient } from '@av/client';
import { WindCapacityError } from '@av/client/wind';
import type { Box } from '@av/pilot';
import { blank, ready, type Reading } from '../../reading.ts';
import { Asks } from '../asks.ts';
import type { Runs } from '../runs.ts';
import { viewOf } from '../view.ts';
import { createDoor } from './door.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const BOX: Box = [195_000, 129_000, 196_000, 130_000];
function openDoor() {
  const door = createDoor({
    api: {} as ApiClient,
    asks: new Asks(),
    runs: {} as Runs,
    clockOf: () => {
      throw new Error('No clock is needed here');
    },
    source: { baseUrl: 'https://api.test', cache: new WindDataCache() }
  });
  const ask = (about: string, load: () => Promise<string>, drop?: () => void): Reading<string> =>
    door.ask({
      kind: 'wind',
      about,
      view: viewOf(BOX),
      load,
      ...(drop ? { drop } : {}),
      most: 10,
      again: () => ask(about, load, drop)
    });
  return ask;
}

it('makes room in a full memory with answers nobody looks at, and tries once more', async () => {
  const ask = openDoor();
  let isFull = true;
  const free = vi.fn(() => {
    isFull = false;
  });
  ask('noon', async () => 'noon', free);
  await vi.advanceTimersByTimeAsync(3000);
  const load = async (): Promise<string> => {
    if (isFull) throw new WindCapacityError();
    return 'one';
  };
  ask('one', load);
  await vi.advanceTimersByTimeAsync(200);
  expect([free.mock.calls.length, ask('one', load)]).toEqual([1, ready('one')]);
});
it('says so when all that fills the memory is on the screen', async () => {
  const ask = openDoor();
  const load = async (): Promise<string> => {
    throw new WindCapacityError();
  };
  ask('noon', load);
  await vi.advanceTimersByTimeAsync(200);
  expect(ask('noon', load)).toEqual(blank('failed'));
});
