import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ApiClient } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { LatLon } from '@av/pilot';
import { STAR_FLAG_STORM, starReasonCode } from '@av/soaring';
import { boltonLclHeightMetersAgl } from '@av/thermodynamics';
import { blank } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createColumns } from './columns.ts';
import type { MapFrame } from './source.ts';

/** One cell per degree. */
const GRID = {
  ...{ kind: 'regular-latlon', lon0: 6, lat0: 60, dx: 1, dy: -1, width: 21, height: 21 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: false }
};
const RATED: readonly LayerId[] = ['star-rating', 'star-rating-reason', 'storm-level'];
const SURFACE: readonly LayerId[] = ['surface-lcl-msl', 'sfc-temp-c', 'sfc-dewpoint-c'];
interface FrameOptions {
  readonly next?: string;
  readonly layers?: readonly LayerId[];
  readonly isStored?: boolean;
  readonly most?: number;
  readonly model?: string;
}
const frame = (
  now: string,
  { next = now, layers = RATED, isStored = false, most = 256, model = 'icon' }: FrameOptions = {}
): MapFrame => {
  const manifest = {
    ...{ buildId: 'b', model, layers, surfaces: [{ kind: 'native', grid: GRID }] },
    descriptors: { maxSampleValues: most, layers: { 'star-rating': { methodId: 'native-star-rating-v19' } } }
  };
  const moment = { now: { id: now }, next: { id: next } };
  return { run: { build: { manifest }, isStored }, moment, name: `${now}|${next}` } as unknown as MapFrame;
};
const cell = (value: number) => ({ status: 'valid', value });
const place = (lat: number) => ({ lat, lon: 11 });
const NO_WEATHER = { rain: null, gust: null };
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
  readonly points: readonly LatLon[];
  readonly frames: readonly string[];
  readonly layers: readonly LayerId[];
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
  const columns = createColumns({ api: { samples } as unknown as ApiClient, requests: new RequestCache(), leaveOut });
  return (one: MapFrame, places: readonly LatLon[]) => columns(one, places);
};
/** Longer than cells are collected for one request, ms. */
const COLLECTED_MS = 200;
const pass = (): Promise<unknown> => vi.advanceTimersByTimeAsync(COLLECTED_MS);
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
/** The column at a place once its answer has loaded. */
async function answered(columns: ReturnType<typeof start>, one: MapFrame, at = place(47)) {
  columns(one, [at]);
  await pass();
  return columns(one, [at]).at(at);
}

it('requests every unknown cell once, at its centre, in batches the server accepts', async () => {
  const samples = served();
  const columns = start(samples);
  const all = [47.1, 46.8, 48.2, 49.6, 50.1].map(place);
  /* two cells and three layers in one request */
  const noon = frame('f1', { most: 6 });
  const first = columns(noon, all);
  expect(all.map(first.at)).toEqual(all.map(() => undefined));
  await pass();
  const known = columns(noon, all);
  expect(all.map(at => known.at(at)?.checks(NO_WEATHER).risks?.storm)).toEqual([0, 0, 1, 1, 1]);
  expect(samples.mock.calls.map(([, { points }]) => points)).toEqual([[place(47), place(48)], [place(50)]]);
  expect(columns(noon, all.slice(1)).at(all[1]!)).toBe(known.at(all[1]!));
  expect(samples).toHaveBeenCalledTimes(2);
  columns(noon, [...all, place(51.3)]);
  await pass();
  expect(samples.mock.lastCall![1].points).toEqual([place(51)]);
});
it('does not ask again for a place on its way when the view moves', async () => {
  const samples = served();
  const slow = vi.fn(async (...how: Parameters<typeof samples>) => {
    await new Promise(done => {
      setTimeout(done, 3 * COLLECTED_MS);
    });
    return samples(...how);
  });
  const columns = start(slow);
  const look = (...lats: readonly number[]) => columns(frame('f1'), lats.map(place));
  look(47, 48);
  await pass();
  look(48, 49);
  await pass();
  expect(slow.mock.calls.map(([, { points }]) => points)).toEqual([[place(47), place(48)], [place(49)]]);
  await vi.advanceTimersByTimeAsync(4 * COLLECTED_MS);
  expect([look(48, 49).at(place(48)), look(48, 49).lack]).toEqual([expect.anything(), null]);
});
it('asks for few places in a request, for more if there are many, and for no more than the server accepts', async () => {
  const sizes = async (one: MapFrame, places: readonly LatLon[]): Promise<readonly number[]> => {
    const samples = served();
    const columns = start(samples);
    columns(one, places);
    await pass();
    return samples.mock.calls.map(([, { points }]) => points.length);
  };
  const five = [47, 48, 49, 50, 51].map(place);
  expect(await sizes(frame('f1', { most: 1e6 }), five)).toEqual([4, 1]);
  /* three layers, so twelve values are those of two places in two frames */
  expect(await sizes(frame('f1', { next: 'f2', most: 12 }), five)).toEqual([2, 2, 1]);
  const many = Array.from({ length: 160 }, (_, i) => ({ lat: 60 - Math.floor(i / 20), lon: 6 + (i % 20) }));
  expect(await sizes(frame('f1', { most: 1e6 }), many)).toEqual(Array(16).fill(10));
});
it('ignores a value without a valid status', async () => {
  const samples = served((lat, id) => ({ ...rated(lat, id), visibility: { status: 'unavailable', value: 300 } }));
  const column = await answered(start(samples), frame('f1', { layers: [...RATED, 'visibility'] }));
  expect(column!.sight).toBeNull();
});
it('uses storms of the frame that ends the hour, and the visibility of the nearest one', async () => {
  const samples = served((lat, id) => ({
    ...rated(lat, id),
    visibility: cell(id === STORMY ? 900 : 20_000),
    'cloud-cover-mid': cell(id === STORMY ? 100 : 40)
  }));
  const layers: readonly LayerId[] = [...RATED, 'visibility', 'cloud-cover-mid'];
  const column = await answered(start(samples), frame('f1', { next: STORMY, layers }));
  expect(column).toMatchObject({ sight: 20_000, mid: 0.4 });
  expect(column!.checks(NO_WEATHER).risks).toMatchObject({ storm: 1 });
  expect(samples.mock.lastCall![1].frames).toEqual(['f1', STORMY]);
});
it('finds the ground of the model from its condensation level, once for all hours', async () => {
  const surface = (temp: number, dew: number) => ({
    'surface-lcl-msl': cell(700 + boltonLclHeightMetersAgl(temp, dew)),
    'sfc-temp-c': cell(temp),
    'sfc-dewpoint-c': cell(dew)
  });
  const samples = served((lat, id) => ({ ...rated(lat, id), ...(id === 'f1' ? surface(22, 9) : {}) }));
  const columns = start(samples);
  const layers = [...RATED, ...SURFACE];
  expect(await answered(columns, frame('f1', { layers }))).toMatchObject({ ground: expect.closeTo(700, 6) as number });
  expect(await answered(columns, frame('f2', { layers }))).toMatchObject({ ground: expect.closeTo(700, 6) as number });
  expect(samples.mock.calls.map(([, asked]) => asked.layers)).toEqual([layers, RATED]);
  /* another model has another ground */
  await answered(columns, frame('f3', { layers, model: 'gfs' }));
  expect(samples.mock.lastCall![1].layers).toEqual(layers);
  const dry = start(served((lat, id) => ({ ...rated(lat, id), ...surface(22, 9), 'sfc-dewpoint-c': undefined })));
  expect(await answered(dry, frame('f1', { layers }))).toMatchObject({ ground: null });
});
it('warns of showers nearby only where the rain at the place does not show them', async () => {
  const reason = starReasonCode({ status: 'hazard', stars: 0, factor: 'rain', flags: 0, checks: 0 })!;
  const ruledOut = { status: 'hazard', value: null };
  const columns = start(
    served(() => ({ 'star-rating': ruledOut, 'star-rating-reason': cell(reason), 'storm-level': cell(0) }))
  );
  const column = await answered(columns, frame('f1'));
  const showersWith = (rain: number) => column!.checks({ rain, gust: null }).risks?.showers;
  expect([showersWith(0), showersWith(2)]).toEqual([2, 0]);
});
it('warns of gusts nearby only where the gusts at the place do not show them', async () => {
  const reason = starReasonCode({ status: 'valid', stars: 0.5, factor: 'gusts', flags: 0, checks: 0 })!;
  const samples = served(() => ({
    'star-rating': cell(0.5),
    'star-rating-reason': cell(reason),
    'storm-level': cell(0)
  }));
  const column = await answered(start(samples), frame('f1'));
  const gustsWith = (gust: number) => column!.checks({ rain: 0, gust }).risks?.gust;
  expect([gustsWith(3), gustsWith(11)]).toEqual([1, 0]);
});
it('knows the rain at the place also if only the earlier frame is rated', async () => {
  const reason = starReasonCode({ status: 'hazard', stars: 0, factor: 'rain', flags: 0, checks: 0 })!;
  const samples = served((_lat, id) =>
    id === 'f1'
      ? { 'star-rating': { status: 'hazard', value: null }, 'star-rating-reason': cell(reason), 'storm-level': cell(0) }
      : {}
  );
  const column = await answered(start(samples), frame('f1', { next: 'f2' }));
  const showersWith = (rain: number) => column!.checks({ rain, gust: null }).risks?.showers;
  expect([showersWith(0), showersWith(2)]).toEqual([2, 0]);
});
it('requests an hour again after it was removed', async () => {
  const columns = start(served());
  /* more hours than the cache holds */
  for (let i = 0; i < 70; i++) await answered(columns, frame(`f${i}`));
  expect(columns(frame('f0'), [place(47)]).at(place(47))).toBeUndefined();
  expect(await answered(columns, frame('f0'))).not.toBeNull();
});
it('returns null without reasons in the run, outside of its grid, from the phone, and without a response', async () => {
  expect(start(served())(frame('f1', { layers: ['star-rating'] }), [place(47)]).at(place(47))).toBeNull();
  expect(start(served())(frame('f1'), []).at(place(85))).toBeNull();
  const samples = served();
  expect(start(samples)(frame('f1', { isStored: true }), [place(47)]).at(place(47))).toBeNull();
  expect(samples).not.toHaveBeenCalled();
  const down = vi.fn(async () => {
    throw new Error('down');
  });
  const columns = start(down as unknown as ReturnType<typeof served>);
  expect(await answered(columns, frame('f1'))).toBeNull();
  expect(columns(frame('f1'), [place(47)]).lack).toEqual(blank('failed'));
});
it('reports places that the run excludes', async () => {
  const leaveOut = vi.fn();
  const none = { status: 'outside-domain', value: null };
  const samples = served(() => ({ 'star-rating': none, 'star-rating-reason': none, 'storm-level': none }));
  await answered(start(samples, leaveOut), frame('f1'));
  expect(leaveOut.mock.calls.map(([, at]) => at as unknown)).toEqual([place(47)]);
});
it('is null after a few seconds without an answer, and complete after it', async () => {
  const answer = served();
  let respond = (): void => {};
  const samples = vi.fn(async (build: unknown, asked: Asked) => {
    await new Promise<void>(done => {
      respond = done;
    });
    return answer(build, asked);
  });
  const columns = start(samples as unknown as ReturnType<typeof served>);
  const read = () => columns(frame('f1'), [place(47)]);
  read();
  await vi.advanceTimersByTimeAsync(1000);
  expect(read().at(place(47))).toBeUndefined();
  await vi.advanceTimersByTimeAsync(4000);
  const late = read();
  expect(late.at(place(47))).toBeNull();
  respond();
  await vi.advanceTimersByTimeAsync(100);
  expect(read().at(place(47))).toMatchObject({ mid: null });
});
