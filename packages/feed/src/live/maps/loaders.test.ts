import { afterEach, expect, it, vi } from 'vitest';
import { FieldMapSource, LiftMapSource, WindDataCache } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { Box } from '@av/pilot';
import { buildOf, CYCLE } from '../../../test/served.ts';
import { viewOf } from '../view.ts';
import { createLoaders } from './loaders.ts';
import type { MapView } from './source.ts';

const BOX: Box = [195_000, 129_000, 196_000, 130_000];
const build = buildOf({ model: 'icon-eu', id: 'b', cycle: CYCLE, hours: [9, 10] });
const moment = { now: { id: 'f9' }, next: { id: 'f10' } };
const mapView = { view: viewOf(BOX), frame: { run: { build }, moment } } as unknown as MapView;
const { signal } = new AbortController();
afterEach(() => {
  vi.restoreAllMocks();
});

it('reads rain and gusts from the frame that ends the hour, and the state of the air from the nearest one', async () => {
  const fields = vi.spyOn(FieldMapSource.prototype, 'load').mockResolvedValue('unavailable');
  const lifts = vi.spyOn(LiftMapSource.prototype, 'load').mockResolvedValue('unavailable');
  const { layer, lift } = createLoaders({ baseUrl: 'https://api.test', cache: new WindDataCache() });
  const layers: readonly LayerId[] = ['precip-rate', 'wind-gust-10m', 'cape-jkg', 'cloud-cover-total'];
  for (const id of layers) await layer(id, mapView, signal, () => {});
  await lift(mapView, signal, () => {});
  expect([...fields.mock.calls, ...lifts.mock.calls].map(([{ frame }]) => frame)).toEqual(
    ['f10', 'f10', 'f9', 'f9', 'f9']
  );
});
