import { expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import { STAR_FLAG_STORM, starReasonCode } from '@av/soaring';
import { Asks } from './asks.ts';
import { createRisks } from './risks.ts';

const build = (id: string, layers = ['star-rating', 'star-rating-reason', 'storm-level']) =>
  ({
    manifest: {
      buildId: id,
      layers,
      descriptors: { maxSampleValues: 6, layers: { 'star-rating': { methodId: 'native-star-rating-v19' } } }
    }
  }) as unknown as PinnedBuild;
const cell = (value: number) => ({ status: 'valid', value });
const place = (lat: number) => ({ lat, lon: 11 });
/** Storms north of 48°, and one cell for each whole degree. */
const served = () =>
  vi.fn(
    async (
      _build: unknown,
      { points, frames }: { readonly points: readonly { readonly lat: number }[]; readonly frames: readonly string[] }
    ) => ({
      points: points.map(({ lat }, index) => ({
        index,
        sample: {
          frames: [
            {
              id: frames[0],
              layers: {
                'star-rating': cell(1),
                'star-rating-reason': cell(
                  starReasonCode({
                    status: 'valid',
                    stars: 1,
                    factor: lat >= 48 ? 'storm-nearby' : 'climb',
                    flags: lat >= 48 ? STAR_FLAG_STORM : 0,
                    checks: 0
                  })!
                ),
                'storm-level': cell(0)
              }
            }
          ]
        }
      }))
    })
  );
const start = (samples: ReturnType<typeof served>) =>
  createRisks({ samples } as unknown as ApiClient, new Asks(), (_, { lat }) =>
    lat > 80 ? null : String(Math.floor(lat))
  );

it('asks once for every cell it does not know, in requests the server takes', async () => {
  const samples = served();
  const risks = start(samples);
  const run = build('b');
  const all = [47.1, 47.8, 48.2, 49.5, 50.1].map(place);
  const first = risks(run, 'f1', all);
  expect(all.map(first.of)).toEqual(all.map(() => undefined));
  await vi.waitFor(() => {
    expect(risks(run, 'f1', all).since).not.toBe(first.since);
  });
  const known = risks(run, 'f1', all);
  expect(all.map(at => known.of(at)?.storm)).toEqual([0, 0, 1, 1, 1]);
  /* four cells, two at a time */
  expect(samples).toHaveBeenCalledTimes(2);
  expect(risks(run, 'f1', all.slice(1)).since).toBe(known.since);
  expect(samples).toHaveBeenCalledTimes(2);
  risks(run, 'f1', [...all, place(51)]);
  await vi.waitFor(() => {
    expect(samples).toHaveBeenCalledTimes(3);
  });
  expect(samples.mock.lastCall![1].points).toEqual([place(51)]);
});
it('asks again for an hour that was let go', async () => {
  const samples = served();
  const risks = start(samples);
  const run = build('b');
  const look = (frame: string) => risks(run, frame, [place(47)]).of(place(47));
  /* more hours than are kept */
  for (let i = 0; i < 40; i++) {
    look(`f${i}`);
    await vi.waitFor(() => {
      expect(look(`f${i}`)?.storm).toBe(0);
    });
  }
  expect(look('f0')).toBeUndefined();
  await vi.waitFor(() => {
    expect(look('f0')?.storm).toBe(0);
  });
});
it('says that nobody checked where the run has no reasons, outside its grid, and without an answer', async () => {
  const samples = served();
  expect(start(samples)(build('old', ['star-rating']), 'f1', [place(47)]).of(place(47))).toBeNull();
  expect(start(samples)(build('b'), 'f1', []).of(place(85))).toBeNull();
  const risks = start(
    vi.fn(async () => {
      throw new Error('down');
    }) as unknown as ReturnType<typeof served>
  );
  const run = build('b');
  risks(run, 'f1', [place(47)]);
  await vi.waitFor(() => {
    expect(risks(run, 'f1', [place(47)]).of(place(47))).toBeNull();
  });
});
