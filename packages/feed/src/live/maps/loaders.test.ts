import { afterEach, describe, expect, it, vi } from 'vitest';
import { FieldMapSource, LiftMapSource, WindDataCache, type FieldMosaic, type LiftMosaic } from '@av/client';
import { WindSampler } from '@av/client/wind';
import { LAYERS, type LayerId } from '@av/contracts/layers';
import type { Box } from '@av/pilot';
import { buildOf, CYCLE } from '../../../test/served.ts';
import { viewOf } from '../view.ts';
import { createLoaders } from './loaders.ts';
import type { MapView } from './source.ts';

const BOX: Box = [195_000, 129_000, 196_000, 130_000];
/** The layers of a build whose gusts are those of an hour, and that has its own rule for the cells of thermals. */
const OWN = { ...LAYERS['thermal-velocity'], noLiftSampleValue: 0.7 };
const layers = {
  ...LAYERS,
  'wind-gust-10m': { ...LAYERS['wind-gust-10m'], timeSupport: 'interval-maximum' },
  'thermal-velocity': OWN
};
const { manifest } = buildOf({ model: 'icon-eu', id: 'b', cycle: CYCLE, hours: [9, 10] });
const [native] = manifest.surfaces;
const build = {
  manifest: {
    ...manifest,
    surfaces: [native, { ...native, kind: 'fine' }],
    descriptors: { layers }
  }
};
const moment = { now: { id: 'f9' }, next: { id: 'f10' } };
const mapView = { view: viewOf(BOX), frame: { run: { build }, moment } } as unknown as MapView;
const { signal } = new AbortController();
const TILES = { release() {} };
const { layer, lift } = createLoaders({ baseUrl: 'https://api.test', cache: new WindDataCache() });
afterEach(() => {
  vi.restoreAllMocks();
});

it('reads rain and gusts from the frame that ends the hour, and the state of the air from the nearest one', async () => {
  const fields = vi.spyOn(FieldMapSource.prototype, 'load').mockResolvedValue('unavailable');
  const lifts = vi.spyOn(LiftMapSource.prototype, 'load').mockResolvedValue('unavailable');
  const read: readonly LayerId[] = ['precip-rate', 'wind-gust-10m', 'cape-jkg', 'cloud-cover-total'];
  for (const id of read) expect(await layer(id, mapView, signal, () => {})).toBeNull();
  expect(await lift(mapView, signal, () => {})).toBeNull();
  expect([...fields.mock.calls, ...lifts.mock.calls].map(([{ frame }]) => frame)).toEqual([
    'f10',
    'f10',
    'f9',
    'f9',
    'f9'
  ]);
});
it('has the grid of the tiles, and the rule of the build for their cells', async () => {
  vi.spyOn(FieldMapSource.prototype, 'load').mockResolvedValue(TILES as unknown as FieldMosaic);
  vi.spyOn(LiftMapSource.prototype, 'load').mockResolvedValue(TILES as unknown as LiftMosaic);
  const tiles = { mosaic: TILES, grid: native!.grid };
  expect(await layer('thermal-velocity', mapView, signal, () => {})).toEqual({ ...tiles, reduction: OWN });
  const [top, depth] = [LAYERS['usable-lift-msl'], LAYERS['usable-lift-agl']];
  expect(await lift(mapView, signal, () => {})).toEqual({ ...tiles, top, depth });
});
it('asks neighbouring tiles of fields and lift in one request, as the server says', async () => {
  const ranged = (source: unknown) => (source as { options: { coalesceSpans?: boolean } }).options.coalesceSpans;
  const seen: (boolean | undefined)[] = [];
  vi.spyOn(FieldMapSource.prototype, 'load').mockImplementation(async function (this: unknown) {
    seen.push(ranged(this));
    return 'unavailable';
  });
  vi.spyOn(LiftMapSource.prototype, 'load').mockImplementation(async function (this: unknown) {
    seen.push(ranged(this));
    return 'unavailable';
  });
  const server = createLoaders({ baseUrl: 'https://api.test', cache: new WindDataCache(), coalesceSpans: true });
  await server.layer('cape-jkg', mapView, signal, () => {});
  await server.lift(mapView, signal, () => {});
  expect(seen).toEqual([true, true]);
});
it('has no tiles of a layer that is not in the build', async () => {
  const run = { build: { manifest: { ...build.manifest, layers: [] } } };
  const other = { ...mapView, frame: { run, moment } } as unknown as MapView;
  expect([await layer('cape-jkg', other, signal, () => {}), await lift(other, signal, () => {})]).toEqual([null, null]);
});

describe('the winds', () => {
  const { surfaceWinds, winds } = createLoaders({ baseUrl: 'https://api.test', cache: new WindDataCache() });
  type Use = Omit<Parameters<typeof surfaceWinds>[1], 'heights'>;
  /** Whether averages are requested for a use. */
  async function requested(use: Use) {
    const load = vi.spyOn(WindSampler.prototype, 'load').mockResolvedValue('unavailable');
    expect(await surfaceWinds(mapView, { heights: [], ...use }, signal, () => {})).toBeNull();
    return load.mock.lastCall![0].overview;
  }
  it.each([true, false])('asks for the whole column with the surface (visible %s)', async isVisible => {
    const load = vi.spyOn(WindSampler.prototype, 'load').mockResolvedValue('ready');
    const stack = { heights: [100], withGround: true, withLift: true };
    const hold = Object.assign(() => {}, { isVisible });
    const source = await surfaceWinds(mapView, stack, signal, hold);
    expect(load.mock.lastCall![0]).toMatchObject({ stack, height: 'surface', signal });
    expect(source).toMatchObject({ priority: isVisible ? 'foreground' : 'background' });
    source?.dispose();
  });
  it('only requests compact projections for active native online maps', async () => {
    const load = vi.spyOn(WindSampler.prototype, 'load').mockResolvedValue('unavailable');
    const stored = { ...mapView, frame: { ...mapView.frame, run: { ...mapView.frame.run, isStored: true } } };
    const top = { heights: [100], withGround: true, withLift: true, compact: true };
    await winds(mapView, { height: 'surface', compact: true }, signal, () => {});
    await surfaceWinds(mapView, top, signal, () => {});
    await surfaceWinds(stored, top, signal, () => {});
    await surfaceWinds(mapView, { ...top, isAveraged: true }, signal, () => {});
    await surfaceWinds(mapView, { heights: [100], withGround: true }, signal, () => {});
    expect(load.mock.calls.map(([request]) => request.compact)).toEqual([true, true, false, false, false]);
    expect(load.mock.calls[1]![0].stack).not.toHaveProperty('compact');
  });
  it('are averages where that is enough', async () => {
    expect([await requested({}), await requested({ isAveraged: true })]).toEqual([false, true]);
  });
});
