import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WindCapacityError } from '@av/client/wind';
import type { Box } from '@av/pilot';
import { mapSourceWith } from '../../../test/mapsource.ts';
import { blank, LOADING, ready, type Reading } from '../../reading.ts';
import { viewOf } from '../view.ts';
import type { Hold } from './retained.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const BOX: Box = [195_000, 129_000, 196_000, 130_000];
function openDoor() {
  const { maps } = mapSourceWith({});
  const read = (about: string, load: (hold: Hold) => Promise<string>, box = BOX): Reading<string> =>
    maps.read({
      kind: 'wind',
      key: about,
      view: viewOf(box),
      load: (_signal, hold) => load(hold),
      max: 10,
      repeat: () => read(about, load, box)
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
it('fails if only visible answers fill the memory', async () => {
  const read = openDoor();
  const load = async (): Promise<string> => {
    throw new WindCapacityError();
  };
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
