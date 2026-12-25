import { expect, it, vi } from 'vitest';
import type { ApiClient } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { LatLon } from '@av/pilot';
import { STAR_FLAG_STORM, starReasonCode } from '@av/soaring';
import { RequestCache } from '../requests.ts';
import { createChecks } from './checks.ts';
import type { MapFrame } from './source.ts';

/** One cell per degree. */
const GRID = {
  ...{ kind: 'regular-latlon', lon0: 6, lat0: 60, dx: 1, dy: -1, width: 21, height: 21 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: false }
};
const RATED: readonly LayerId[] = ['star-rating', 'star-rating-reason', 'storm-level'];
const frame = (now: string, { next = now, layers = RATED, isStored = false } = {}): MapFrame => {
  const manifest = {
    buildId: 'b',
    layers,
    surfaces: [{ kind: 'native', grid: GRID }],
    /* two cells and three layers in one request */
    descriptors: { maxSampleValues: 6, layers: { 'star-rating': { methodId: 'native-star-rating-v19' } } }
  };
  const moment = { now: { id: now }, next: { id: next } };
  return { run: { build: { manifest }, isStored }, moment, name: `${now}|${next}` } as unknown as MapFrame;
};
const cell = (value: number) => ({ status: 'valid', value });
const place = (lat: number) => ({ lat, lon: 11 });
const STORMY = 'late';
/** Storms north of 48°, and everywhere in one frame. */
const rated = (lat: number, id: string) => {
  const isStormy = lat >= 48 || id === STORMY;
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
const start = (samples: ReturnType<typeof served>, leaveOut = vi.fn()) => {
  const checks = createChecks({ samples } as unknown as ApiClient, new RequestCache(), leaveOut);
  return (one: MapFrame, places: readonly LatLon[]) => checks(one, places, 'here');
};

it('requests every unknown cell once, in batches the server accepts', async () => {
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
/** The checks of a place once its answer has loaded. */
const answered = (checks: ReturnType<typeof start>, one: MapFrame, at = place(47)) =>
  vi.waitFor(() => {
    const checked = checks(one, [at]).of(at);
    expect(checked).not.toBeUndefined();
    return checked;
  });
it('uses storms of the frame that ends the hour, and the visibility of the nearest one', async () => {
  const samples = served((lat, id) => ({
    ...rated(lat, id),
    visibility: cell(id === STORMY ? 900 : 20_000),
    'cloud-cover-mid': cell(id === STORMY ? 100 : 40)
  }));
  const layers: readonly LayerId[] = [...RATED, 'visibility', 'cloud-cover-mid'];
  const checked = await answered(start(samples), frame('f1', { next: STORMY, layers }));
  expect(checked).toMatchObject({ risks: { storm: 1 }, sight: 20_000, mid: 0.4 });
  expect(samples.mock.lastCall![1].frames).toEqual(['f1', STORMY]);
});
it('requests an hour again after it was removed', async () => {
  const checks = start(served());
  /* more hours than the cache holds */
  for (let i = 0; i < 70; i++) await answered(checks, frame(`f${i}`));
  expect(checks(frame('f0'), [place(47)]).of(place(47))).toBeUndefined();
  expect(await answered(checks, frame('f0'))).toMatchObject({ risks: { storm: 0 } });
});
it('returns null without reasons in the run, outside of its grid, from the phone, and without a response', async () => {
  expect(start(served())(frame('f1', { layers: ['star-rating'] }), [place(47)]).of(place(47))).toBeNull();
  expect(start(served())(frame('f1'), []).of(place(85))).toBeNull();
  const samples = served();
  expect(start(samples)(frame('f1', { isStored: true }), [place(47)]).of(place(47))).toBeNull();
  expect(samples).not.toHaveBeenCalled();
  const down = vi.fn(async () => {
    throw new Error('down');
  });
  expect(await answered(start(down as unknown as ReturnType<typeof served>), frame('f1'))).toBeNull();
});
it('reports places that the run excludes', async () => {
  const leaveOut = vi.fn();
  const none = { status: 'outside-domain', value: null };
  const samples = served(() => ({ 'star-rating': none, 'star-rating-reason': none, 'storm-level': none }));
  await answered(start(samples, leaveOut), frame('f1'));
  expect(leaveOut.mock.calls.map(([, at]) => at as unknown)).toEqual([place(47)]);
});
