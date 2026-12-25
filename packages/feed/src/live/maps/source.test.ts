import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WindCapacityError } from '@av/client/wind';
import type { Box } from '@av/pilot';
import { mapSourceWith } from '../../../test/mapsource.ts';
import { blank, LOADING, ready, type Reading } from '../../reading.ts';
import { viewOf } from '../view.ts';
import type { Retain } from './retained.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const BOX: Box = [195_000, 129_000, 196_000, 130_000];
function openDoor() {
  const { maps } = mapSourceWith({});
  const ask = (about: string, load: (hold: Retain) => Promise<string>, box = BOX): Reading<string> =>
    maps.ask({
      kind: 'wind',
      about,
      view: viewOf(box),
      load: (_signal, hold) => load(hold),
      most: 10,
      again: () => ask(about, load, box)
    });
  return ask;
}

it('makes room in a full memory with answers nobody looks at, and tries once more', async () => {
  const ask = openDoor();
  let isFull = true;
  const free = vi.fn(() => {
    isFull = false;
  });
  ask('noon', async hold => {
    hold(free);
    return 'noon';
  });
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
it('shows the view beside the one that is asked for, and says that this one is still missing', async () => {
  const ask = openDoor();
  const at = (x: number): Box => [x, 129_000, x + 500, 129_500];
  const mapView = (view: Box, load: () => Promise<string>): Reading<string> => ask('noon', load, view);
  mapView(at(195_000), async () => 'west');
  await vi.advanceTimersByTimeAsync(200);
  const broken = async (): Promise<string> => {
    throw new Error('503');
  };
  expect(mapView(at(197_000), broken)).toEqual(ready('west', LOADING));
  await vi.advanceTimersByTimeAsync(200);
  expect(mapView(at(197_000), broken)).toEqual(ready('west', blank('failed')));
});
