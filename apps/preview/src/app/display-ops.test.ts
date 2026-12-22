import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { DEFAULT_MODEL, MODEL_OPTIONS } from '@av/contracts/model-options';
import { fixtureBuild } from '~tests/forecast-fixture';

const network = vi.hoisted(() => ({ online: null as unknown as { value: boolean; peek(): boolean } }));
vi.mock('../platform/network', async () => ({ online: network.online = (await import('@preact/signals')).signal(true) }));

import { signal } from '@preact/signals';
import type { PreviewContext } from './context';
import { createDisplayOps, installDerivedViews, type PreviewOps } from './display-ops';

/** The link flag `updateTimeUi` hands the Clock for `model`'s build seen at `lat`. */
function link(model: string, lat: number, { outlook = true, point = null as { lat: number; lon: number } | null, run = null as string | null } = {}): boolean {
  const base = fixtureBuild(), build = { ...base, manifest: { ...base.manifest, model } };
  const update = vi.fn();
  const ctx = {
    store: { writer: {}, view: {} }, state: {},
    live: { timeline: { update }, map: { getCenter: () => ({ lat, lng: 8 }) }, point: point && { at: () => point } },
    build: () => build, selectedFrame: () => null, forecast: () => ({ expired: false, mapFailed: false }), intent: () => ({ requestedTime: null, requestedRun: run }),
    forecastSession: { outlook: (id: string) => outlook && id === DEFAULT_MODEL }
  } as unknown as PreviewContext;
  createDisplayOps(ctx, {} as PreviewOps).updateTimeUi();
  return update.mock.calls[0]![4] as boolean;
}

it('ends a regional model Clock in the GFS link only online, inside GFS\'s latitude band, once GFS publishes its outlook', () => {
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

it('does not rewrite root chrome or windgram theme dataset attributes when requestedTime scrubs', () => {
  const intent = signal({ theme: 'stone', windgramTheme: 'paper', liftVisible: true, requestedTime: '2026-06-01T10:00:00Z' });
  const forecast = signal({ build: null, timeZone: 'UTC' });
  const overlay = signal({ requested: null, previewReadyFrames: [], detailReadyFrames: [], viewLoading: false });
  const writes: Array<[string, string]> = [];
  const backing: Record<string, string> = {};
  const dataset = new Proxy(backing, {
    set(target, prop: string, value: string) {
      writes.push([prop, value]);
      target[prop] = value;
      return true;
    },
  });
  const root = { dataset } as unknown as HTMLElement;
  const ctx = {
    store: { writer: { notices: vi.fn() }, view: { intent, forecast, overlay } },
    live: { timeline: { setShowing: vi.fn(), rewarm: vi.fn() } },
  } as unknown as PreviewContext;
  const controller = new AbortController();
  installDerivedViews(ctx, root, controller.signal);
  expect(writes).toEqual([['chrome', 'light'], ['wgTheme', 'paper']]);
  writes.length = 0;

  intent.value = { ...intent.value, requestedTime: '2026-06-01T11:00:00Z' };
  intent.value = { ...intent.value, requestedTime: '2026-06-01T12:00:00Z' };
  expect(writes).toEqual([]);

  intent.value = { ...intent.value, theme: 'slate' };
  expect(writes).toEqual([['chrome', 'dark']]);
  writes.length = 0;

  intent.value = { ...intent.value, windgramTheme: 'navy' };
  expect(writes).toEqual([['wgTheme', 'navy']]);
  controller.abort();
});
