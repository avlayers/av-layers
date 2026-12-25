import { expect, it, vi } from 'vitest';
import type { ApiClient } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { STAR_FLAG_STORM, starReasonCode } from '@av/soaring';
import { RequestCache } from '../requests.ts';
import { createChecks } from './checks.ts';
import type { MapFrame } from './source.ts';

/** One cell for each whole degree. */
const GRID = {
  ...{ kind: 'regular-latlon', lon0: 6, lat0: 60, dx: 1, dy: -1, width: 21, height: 21 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: false }
};
const RATED: readonly LayerId[] = ['star-rating', 'star-rating-reason', 'storm-level'];
const frame = (now: string, { next = now, layers = RATED } = {}): MapFrame => {
  const manifest = {
    buildId: 'b',
    layers,
    surfaces: [{ kind: 'native', grid: GRID }],
    /* two cells and three layers in one request */
    descriptors: { maxSampleValues: 6, layers: { 'star-rating': { methodId: 'native-star-rating-v19' } } }
  };
  const moment = { now: { id: now }, next: { id: next } };
  return { run: { build: { manifest } }, moment, name: `${now}|${next}` } as unknown as MapFrame;
};
const cell = (value: number) => ({ status: 'valid', value });
const place = (lat: number) => ({ lat, lon: 11 });
const STORMY = 'late';
/** Storms north of 48°, and everywhere in one frame. */
const rated = (lat: number, frame: string) => {
  const isStormy = lat >= 48 || frame === STORMY;
  const reason = starReasonCode({
    ...{ status: 'valid', stars: 1, checks: 0 },
    factor: isStormy ? 'storm-nearby' : 'climb',
    flags: isStormy ? STAR_FLAG_STORM : 0
  })!;
  return { 'star-rating': cell(1), 'star-rating-reason': cell(reason), 'storm-level': cell(0) };
};
interface Asked {
  readonly points: readonly { readonly lat: number }[];
  readonly frames: readonly string[];
}
type Answer = (lat: number, frame: string) => Readonly<Record<string, unknown>>;
const served = (answer: Answer = rated) =>
  vi.fn(async (_build: unknown, { points, frames }: Asked) => ({
    points: points.map(({ lat }, index) => ({
      index,
      sample: { frames: frames.map(id => ({ id, layers: answer(lat, id) })) }
    }))
  }));
const start = (samples: ReturnType<typeof served>, leaveOut = vi.fn()) =>
  createChecks({ samples } as unknown as ApiClient, new RequestCache(), leaveOut);

it('asks once for every cell it does not know, in requests the server takes', async () => {
  const samples = served();
  const checks = start(samples);
  const all = [47.1, 46.8, 48.2, 49.6, 50.1].map(place);
  const noon = frame('f1');
  const first = checks(noon, all);
  expect(all.map(first.of)).toEqual(all.map(() => undefined));
  await vi.waitFor(() => {
    expect(checks(noon, all).since).not.toBe(first.since);
  });
  const known = checks(noon, all);
  expect(all.map(at => known.of(at)?.risks?.storm)).toEqual([0, 0, 1, 1, 1]);
  /* three cells, two at a time */
  expect(samples).toHaveBeenCalledTimes(2);
  expect(checks(noon, all.slice(1)).since).toBe(known.since);
  expect(samples).toHaveBeenCalledTimes(2);
  checks(noon, [...all, place(51)]);
  await vi.waitFor(() => {
    expect(samples).toHaveBeenCalledTimes(3);
  });
  expect(samples.mock.lastCall![1].points).toEqual([place(51)]);
});
/** What is known of a place once its answer is here. */
const answered = (checks: ReturnType<typeof start>, one: MapFrame, at = place(47)) =>
  vi.waitFor(() => {
    const checked = checks(one, [at]).of(at);
    expect(checked).not.toBeUndefined();
    return checked;
  });
it('takes storms from the frame that ends the hour, and how far one sees from the nearest', async () => {
  const samples = served((lat, frame) => ({
    ...rated(lat, frame),
    visibility: cell(frame === STORMY ? 900 : 20_000),
    'cloud-cover-mid': cell(frame === STORMY ? 100 : 40)
  }));
  const layers: readonly LayerId[] = [...RATED, 'visibility', 'cloud-cover-mid'];
  const checked = await answered(start(samples), frame('f1', { next: STORMY, layers }));
  expect(checked).toMatchObject({ risks: { storm: 1 }, sight: 20_000, mid: 0.4 });
  expect(samples.mock.lastCall![1].frames).toEqual(['f1', STORMY]);
});
it('asks again for an hour that was let go', async () => {
  const checks = start(served());
  /* more hours than are kept */
  for (let i = 0; i < 40; i++) await answered(checks, frame(`f${i}`));
  expect(checks(frame('f0'), [place(47)]).of(place(47))).toBeUndefined();
  expect(await answered(checks, frame('f0'))).toMatchObject({ risks: { storm: 0 } });
});
it('says that nobody checked where the run has no reasons, outside its grid, and without an answer', async () => {
  expect(start(served())(frame('f1', { layers: ['star-rating'] }), [place(47)]).of(place(47))).toBeNull();
  expect(start(served())(frame('f1'), []).of(place(85))).toBeNull();
  const down = vi.fn(async () => {
    throw new Error('down');
  });
  expect(await answered(start(down as unknown as ReturnType<typeof served>), frame('f1'))).toBeNull();
});
it('tells of a place that the run leaves out', async () => {
  const leaveOut = vi.fn();
  const none = { status: 'outside-domain', value: null };
  const samples = served(() => ({ 'star-rating': none, 'star-rating-reason': none, 'storm-level': none }));
  await answered(start(samples, leaveOut), frame('f1'));
  expect(leaveOut.mock.calls.map(([, at]) => at as unknown)).toEqual([place(47)]);
});
