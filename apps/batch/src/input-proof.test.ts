import { expect, it, vi } from 'vitest';
import { getProduct } from '@av/contracts/models';
import type { ForecastProvider } from './provider.js';

vi.mock('@av/forecast', async importOriginal => ({ ...await importOriginal<typeof import('@av/forecast')>(), validateNormalizedFrame: vi.fn() }));
import { proveForecastInputs } from './input-proof.js';

const CYCLE = '2026-12-09T00:00:00.000Z';
const gfs = getProduct('gfs')!;
const product = { ...gfs, frameHours: [1, 2, 3, 4, 5, 6, 72, 75, 78], intervalChange: { fromHour: 75, hours: 3 } };

/** A session whose frames carry a trailing window of `windowHours(hour)` and whose live transport counters grow per hour. */
function fakeProvider(windowHours: (hour: number) => number) {
  const stats = { requests: 0, bytes: 0 };
  const acquire = vi.fn(async (hour: number) => {
    stats.requests += 1; stats.bytes += hour;
    const end = Date.parse(CYCLE) + hour * 3_600_000, window = { start: new Date(end - windowHours(hour) * 3_600_000).toISOString(), end: new Date(end).toISOString() };
    return { cycle: CYCLE, validAt: window.end, grid: gfs.grid, receipt: { hour },
      intervals: { profileTime: window.end, fluxWindow: window, precipitationWindow: window } };
  });
  const close = vi.fn(async () => {});
  const provider = { maxLevels: 21, open: vi.fn(async () => ({ acquire, close, stats })) } as unknown as ForecastProvider;
  return { provider, acquire, close };
}

it('checks each requested hour against its own source interval in one session', async () => {
  const fake = fakeProvider(hour => hour >= 75 ? 3 : 1);
  const proofs = await proveForecastInputs(product, fake.provider, { cycle: CYCLE, hours: [78, 6] });
  expect(proofs.map(proof => [proof.hour, proof.intervals.fluxWindow])).toEqual([
    [78, { start: '2026-12-12T03:00:00.000Z', end: '2026-12-12T06:00:00.000Z' }],
    [6, { start: '2026-12-09T05:00:00.000Z', end: '2026-12-09T06:00:00.000Z' }]]);
  expect(fake.acquire.mock.calls.map(([hour]) => hour)).toEqual([78, 6]);
  // Each proof keeps the session totals as they stood after its own hour.
  expect(proofs.map(proof => proof.transport)).toEqual([{ requests: 1, bytes: 78 }, { requests: 2, bytes: 84 }]);
  expect(fake.provider.open).toHaveBeenCalledOnce();
  expect(fake.close).toHaveBeenCalledOnce();
});

it('keeps the sixth frame as the default proof hour', async () => {
  const fake = fakeProvider(() => 1);
  expect((await proveForecastInputs(product, fake.provider, { cycle: CYCLE })).map(proof => proof.hour)).toEqual([6]);
});

it.each([
  ['a 1 h window past the change', [78], () => 1],
  ['a 3 h window before the change', [6], () => 3]
])('refuses %s', async (_name, hours, windowHours) => {
  const fake = fakeProvider(windowHours);
  await expect(proveForecastInputs(product, fake.provider, { cycle: CYCLE, hours })).rejects.toThrow(`Input proof interval mismatch at hour ${hours[0]}`);
  expect(fake.close).toHaveBeenCalledOnce();
});

it('refuses an hour off the configured axis before opening a session', async () => {
  const fake = fakeProvider(() => 1);
  for (const hours of [[7], []]) await expect(proveForecastInputs(product, fake.provider, { cycle: CYCLE, hours })).rejects.toThrow('configured frame hours');
  expect(fake.provider.open).not.toHaveBeenCalled();
});
