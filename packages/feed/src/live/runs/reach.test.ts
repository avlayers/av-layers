import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ApiClient } from '@av/client';
import { buildOf, CYCLE, firstHours, PLACE } from '../../../test/served.ts';
import { RequestCache } from '../requests.ts';
import { createReach, SETTLE_MS } from './reach.ts';
import type { LiveRun } from './run.ts';

const runOf = (model: 'icon-eu' | 'gfs'): LiveRun =>
  ({ id: `${model}-1`, build: buildOf({ model, id: '1', cycle: CYCLE, hours: firstHours(6) }) }) as unknown as LiveRun;
const runs = [runOf('icon-eu'), runOf('gfs')];
const FRAME_MS = 16;

let requests: RequestCache;
let sample: ReturnType<typeof vi.fn>;
let reach: ReturnType<typeof createReach>;
let moving = false;
beforeEach(() => {
  vi.useFakeTimers();
  requests = new RequestCache();
  sample = vi.fn(async (_build: unknown, { lat }: { lat: number }) => ({
    frames: [{ layers: { 'sfc-temp-c': lat > 60 ? { status: 'outside-domain' } : { status: 'ok', value: 20 } } }]
  }));
  moving = false;
  reach = createReach({ sample } as unknown as Pick<ApiClient, 'sample'>, requests, () => moving);
});
afterEach(() => {
  requests.dispose();
  vi.useRealTimers();
});
/** What a frame of the map reads at the middle of the view. */
const frame = (lat: number) => runs.map(run => reach.hasForSure(run, { lat, lon: PLACE.lon }));
/** A full draw: the app renders, then the map paints. */
const render = (lat: number) => {
  requests.beginDraw();
  frame(lat);
  requests.endDraw();
};
/**
 * A fling: each painted frame reads a new cell and ends a draw; feed answers render the app now and then. `frameMs` of a slow phone can be
 * longer than the wait after a stop.
 */
async function fling(from: number, to: number, frames: number, frameMs = FRAME_MS) {
  moving = true;
  for (let i = 0; i <= frames; i++) {
    const lat = from + ((to - from) * i) / frames;
    if (i % 5 === 2) render(lat);
    else {
      frame(lat);
      requests.endDraw();
    }
    await vi.advanceTimersByTimeAsync(frameMs);
  }
  /* the map rests, then settles and draws */
  await vi.advanceTimersByTimeAsync(90);
  moving = false;
  await vi.advanceTimersByTimeAsync(FRAME_MS);
  render(to);
  await vi.advanceTimersByTimeAsync(SETTLE_MS * 2);
}

it('asks for the cell where a fling stops, once for each run, and for none that it passed', async () => {
  await fling(45, 48, 40);
  expect(sample).toHaveBeenCalledTimes(runs.length);
  /* the cell of the last frames */
  for (const [, { lat }] of sample.mock.calls) expect(lat).toBeGreaterThan(47.9);
  expect(frame(48)).toEqual([true, true]);
});

it('waits for the map to stop, however slow its frames', async () => {
  await fling(45, 48, 12, 400);
  expect(sample).toHaveBeenCalledTimes(runs.length);
  for (const [, { lat }] of sample.mock.calls) expect(lat).toBeGreaterThan(47.9);
});

it('asks for none of the cells that a place dragged over a still map passed', async () => {
  for (let i = 0; i <= 20; i++) {
    render(45 + (3 * i) / 20);
    await vi.advanceTimersByTimeAsync(FRAME_MS);
  }
  await vi.advanceTimersByTimeAsync(SETTLE_MS * 2);
  expect(sample).toHaveBeenCalledTimes(runs.length);
  for (const [, { lat }] of sample.mock.calls) expect(lat).toBeGreaterThan(47.9);
});

it('waits a whole wait after the map is first still, so the draw after the stop comes first', async () => {
  moving = true;
  frame(45);
  requests.endDraw();
  await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
  moving = false;
  await vi.advanceTimersByTimeAsync(1 + FRAME_MS);
  render(48);
  await vi.advanceTimersByTimeAsync(SETTLE_MS * 3);
  expect(sample.mock.calls.map(([, { lat }]) => lat)).toEqual([48, 48]);
});

it('waits again if the map moves during the wait after a stop', async () => {
  render(PLACE.lat);
  await vi.advanceTimersByTimeAsync(SETTLE_MS / 2);
  moving = true;
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  expect(sample).not.toHaveBeenCalled();
  await fling(PLACE.lat, PLACE.lat + 3, 20);
  expect(sample).toHaveBeenCalledTimes(runs.length);
});

it('still leaves out a run where the map stops over a place without its data', async () => {
  await fling(58, 62, 20);
  expect(sample).toHaveBeenCalledTimes(runs.length);
  expect(frame(62)).toEqual([false, false]);
});

it('asks for a still map once it has settled, and counts the cell as included until then', async () => {
  render(PLACE.lat);
  expect(frame(PLACE.lat)).toEqual([true, true]);
  await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
  expect(sample).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  expect(sample).toHaveBeenCalledTimes(runs.length);
});
