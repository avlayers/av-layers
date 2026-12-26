import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WindCapacityError } from '@av/client/wind';
import type { Box } from '@av/pilot';
import { mapSourceWith } from '../../../test/mapsource.ts';
import { blank, LOADING, ready, valueOf, type Reading } from '../../reading.ts';
import { viewOf } from '../view.ts';
import type { Hold } from './retained.ts';
import type { Optional } from './source.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const BOX: Box = [195_000, 129_000, 196_000, 130_000];
function openDoor(missedTiles?: () => number) {
  const { maps } = mapSourceWith({ missedTiles });
  const { frame } = valueOf(maps.viewAt(BOX, 0, { model: null }))!;
  type Load = (hold: Hold, optional: Optional) => Promise<string>;
  const read = (what: string, load: Load, box = BOX): Reading<string> =>
    maps.read({
      kind: 'wind',
      frame,
      what,
      view: viewOf(box),
      load: (_signal, hold, optional) => load(hold, optional),
      max: 10,
      repeat: () => read(what, load, box)
    });
  return read;
}

it('removes answers that are not visible if the memory is full, and tries again', async () => {
  const read = openDoor();
  let isFull = true;
  const free = vi.fn(() => {
    isFull = false;
  });
  read('noon', async hold => {
    hold(free);
    return 'noon';
  });
  await vi.advanceTimersByTimeAsync(3000);
  const load = async (): Promise<string> => {
    if (isFull) throw new WindCapacityError();
    return 'one';
  };
  read('one', load);
  await vi.advanceTimersByTimeAsync(200);
  expect([free.mock.calls.length, read('one', load)]).toEqual([1, ready('one')]);
});
it('shows an answer without a part that failed, and requests it again', async () => {
  const read = openDoor();
  let isDown = true;
  const part = async (): Promise<string> => {
    if (isDown) throw new Error('503');
    return 'gusts';
  };
  const load = async (_hold: Hold, optional: Optional) => `winds ${(await optional(part())) ?? '?'}`;
  read('one', load);
  await vi.advanceTimersByTimeAsync(200);
  expect(read('one', load)).toEqual(ready('winds ?', blank('failed')));
  isDown = false;
  await vi.advanceTimersByTimeAsync(3000);
  read('one', load);
  await vi.advanceTimersByTimeAsync(200);
  expect(read('one', load)).toEqual(ready('winds gusts'));
});
it('fails if only visible answers fill the memory', async () => {
  const read = openDoor();
  const full = async (): Promise<string> => {
    throw new WindCapacityError();
  };
  const load = async (_hold: Hold, optional: Optional): Promise<string> => (await optional(full())) ?? 'nothing';
  read('noon', load);
  await vi.advanceTimersByTimeAsync(200);
  expect(read('noon', load)).toEqual(blank('failed'));
});
it('returns the answer of a neighbouring view while the exact one is loading', async () => {
  const read = openDoor();
  const at = (x: number): Box => [x, 129_000, x + 500, 129_500];
  const mapView = (view: Box, load: () => Promise<string>): Reading<string> => read('noon', load, view);
  mapView(at(195_000), async () => 'west');
  await vi.advanceTimersByTimeAsync(200);
  const broken = async (): Promise<string> => {
    throw new Error('503');
  };
  expect(mapView(at(197_000), broken)).toEqual(ready('west', LOADING));
  await vi.advanceTimersByTimeAsync(200);
  expect(mapView(at(197_000), broken)).toEqual(ready('west', blank('failed')));
});
it('shows an answer without tiles that the phone does not have, and requests it again', async () => {
  let missed = 0;
  let hasSignal = false;
  const read = openDoor(() => missed);
  const free = vi.fn();
  const load = vi.fn(async (hold: Hold) => {
    hold(free);
    if (hasSignal) return 'fine';
    missed++;
    return 'coarse';
  });
  read('one', load);
  await vi.advanceTimersByTimeAsync(200);
  expect(read('one', load)).toEqual(ready('coarse', blank('failed')));
  hasSignal = true;
  await vi.advanceTimersByTimeAsync(3000);
  read('one', load);
  await vi.advanceTimersByTimeAsync(200);
  expect([read('one', load), load.mock.calls.length, free.mock.calls.length]).toEqual([ready('fine'), 2, 1]);
});
