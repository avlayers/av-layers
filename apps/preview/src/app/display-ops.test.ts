import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { DEFAULT_MODEL, MODEL_OPTIONS } from '@av/contracts/model-options';
import { fixtureBuild } from '../../../../tests/forecast-fixture';

const network = vi.hoisted(() => ({ online: null as unknown as { value: boolean; peek(): boolean } }));
vi.mock('../platform/network', async () => ({ online: network.online = (await import('@preact/signals')).signal(true) }));

import type { PreviewContext } from './context';
import { createDisplayOps, type PreviewOps } from './display-ops';

/** The link flag `updateTimeUi` hands the rail for `model`'s build seen at `lat`. */
function link(model: string, lat: number, { outlook = true, point = null as { lat: number; lon: number } | null, run = null as string | null } = {}): boolean {
  const base = fixtureBuild(), build = { ...base, manifest: { ...base.manifest, model } };
  const update = vi.fn();
  const ctx = {
    store: { writer: {}, view: {} }, state: {},
    live: { timeline: { update, setRequestedTime() {}, setStale() {} }, map: { getCenter: () => ({ lat, lng: 8 }) }, point: point && { at: () => point } },
    build: () => build, selectedFrame: () => null, forecast: () => ({ expired: false, mapFailed: false }), intent: () => ({ requestedTime: null, requestedRun: run }),
    forecastSession: { outlook: (id: string) => outlook && id === DEFAULT_MODEL }
  } as unknown as PreviewContext;
  createDisplayOps(ctx, {} as PreviewOps).updateTimeUi();
  return update.mock.calls[0]![4] as boolean;
}

it('ends a regional rail in the GFS link only online, inside GFS\'s latitude band, once GFS publishes its outlook', () => {
  expect(link('icon-eu', 47)).toBe(true);
  expect(link(DEFAULT_MODEL, 47)).toBe(false);
  expect(link('icon-eu', 68)).toBe(false);
  // The open point, not the map centre, decides.
  expect(link('icon-eu', 47, { point: { lat: 68, lon: 20 } })).toBe(false);
  expect(link('icon-eu', 68, { point: { lat: 47, lon: 8 } })).toBe(true);
  expect(link('icon-eu', 47, { outlook: false })).toBe(false);
  // A pinned run (a `run=` link) shows none: the view would ask GFS for that run.
  expect(link('icon-eu', 47, { run: 'icon-eu-build' })).toBe(false);
  network.online.value = false;
  expect(link('icon-eu', 47)).toBe(false);
  network.online.value = true;
});

it('takes the band from GFS coverage in models.json', () => {
  const config = JSON.parse(readFileSync(new URL('../../../../packages/contracts/config/models.json', import.meta.url), 'utf8')) as { models: { modelId: string; coverage: { south: number; north: number } }[] };
  const { south, north } = config.models.find(model => model.modelId === DEFAULT_MODEL)!.coverage;
  expect([south, north]).toEqual([-55, 65]);
  const [, bandSouth, , bandNorth] = MODEL_OPTIONS.find(option => option.modelId === DEFAULT_MODEL)!.bounds;
  expect([bandSouth, bandNorth]).toEqual([south, north]);
});
