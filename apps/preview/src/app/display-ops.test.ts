import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { AUTO_MODEL_ID } from '@av/client';
import { DEFAULT_MODEL, MODEL_OPTIONS } from '@av/contracts/model-options';
import { fixtureBuild } from '~tests/forecast-fixture';

const network = vi.hoisted(() => ({ online: null as unknown as { value: boolean; peek(): boolean } }));
vi.mock('../platform/network', async () => ({ online: network.online = (await import('@preact/signals')).signal(true) }));

import { signal } from '@preact/signals';
import type { PreviewContext } from './context';
import { createDisplayOps, installDerivedViews, type PreviewOps } from './display-ops';
import { resetSnowglobeState, snowglobeOpen } from './snowglobe-state';

/** The link chip `updateTimeUi` hands the Clock for `model`'s build seen at `lat`: `name` and `outlook`, or null. */
function link(model: string, lat: number, { outlook = true, point = null as { lat: number; lon: number } | null, run = null as string | null, auto = undefined as string | null | undefined } = {}): { name: string; outlook: boolean } | null {
  const base = fixtureBuild(), build = { ...base, manifest: { ...base.manifest, model } };
  const update = vi.fn();
  const ctx = {
    store: { writer: {}, view: {} }, state: {},
    live: { timeline: { update }, map: { getCenter: () => ({ lat, lng: 8 }) }, point: point && { at: () => point } },
    build: () => build, selectedFrame: () => null, forecast: () => ({ expired: false, mapFailed: false, timeZone: 'UTC' }),
    intent: () => ({ requestedTime: null, requestedRun: run, model: auto === undefined ? model : AUTO_MODEL_ID }),
    forecastSession: { outlook: (id: string) => outlook && id === DEFAULT_MODEL, autoNext: (ms: number) => { expect(Number.isFinite(ms)).toBe(true); return auto ?? null; } }
  } as unknown as PreviewContext;
  createDisplayOps(ctx, {} as PreviewOps).updateTimeUi();
  return update.mock.calls[0]![4] as { name: string; outlook: boolean } | null;
}

/** What `updateTimeUi` hands the Clock for a GFS build mapped past its hourly 72 h: frames, tail ids and hourly count. */
function longMap(fromDevice: boolean, live: object) {
  const base = fixtureBuild(), cycle = '2026-12-10T12:00:00Z', hours = [71, 72, 75, 78];
  const frames = hours.map(hour => ({ id: `f${hour}`, validTime: new Date(Date.parse(cycle) + hour * 3_600_000).toISOString() }));
  const build = { ...base, fromDevice, manifest: { ...base.manifest, model: DEFAULT_MODEL, cycle, frames, mapFrameCount: 3 } };
  return {
    store: { writer: {}, view: { overlay: { value: {} } } }, state: { targetFrames: [] }, live: { ...live, map: { getCenter: () => ({ lat: 47, lng: 8 }) } },
    build: () => build, selectedFrame: () => null, forecast: () => ({ expired: false, mapFailed: false, timeZone: 'UTC' }),
    intent: () => ({ requestedTime: null, requestedRun: null, model: DEFAULT_MODEL }), forecastSession: { outlook: () => false, autoNext: () => null }
  } as unknown as PreviewContext;
}

function clockFrames(fromDevice: boolean): [string[], string[], number] {
  const update = vi.fn();
  createDisplayOps(longMap(fromDevice, { timeline: { update } }), {} as PreviewOps).updateTimeUi();
  const [shown, , , tail, , hourly] = update.mock.calls[0]! as [{ id: string }[], unknown, unknown, { id: string }[], unknown, number];
  return [shown.map(frame => frame.id), tail.map(frame => frame.id), hourly];
}

it('hands the Clock the hourly map\'s length, and offline only the hourly map a pack holds (#1546)', () => {
  expect(clockFrames(false)).toEqual([['f71', 'f72', 'f75'], ['f78'], 2]);
  // A pack holds the hourly map only: its mapped days after stay outlook chips.
  expect(clockFrames(true)).toEqual([['f71', 'f72'], ['f75', 'f78'], 2]);
});

it('counts readiness offline over the frames a pack holds only, so the Clock does not wait on the rest (#1546)', () => {
  const total = (fromDevice: boolean) => {
    const setReadiness = vi.fn();
    createDisplayOps(longMap(fromDevice, { timeline: { setReadiness } }), { fieldLeads: () => false } as unknown as PreviewOps).updatePreparation();
    return setReadiness.mock.calls[0]!.slice(0, 2);
  };
  expect(total(false)).toEqual([3, 3]);
  expect(total(true)).toEqual([2, 2]);
});

const GFS = { name: 'GFS', outlook: true };

it('ends a regional model Clock in the GFS link only online, inside GFS\'s latitude band, once GFS publishes its outlook', () => {
  expect(link('icon-eu', 47)).toEqual(GFS);
  expect(link(DEFAULT_MODEL, 47)).toBeNull();
  expect(link('icon-eu', 68)).toBeNull();
  // The open point, not the map centre, decides.
  expect(link('icon-eu', 47, { point: { lat: 68, lon: 20 } })).toBeNull();
  expect(link('icon-eu', 68, { point: { lat: 47, lon: 8 } })).toEqual(GFS);
  expect(link('icon-eu', 47, { outlook: false })).toBeNull();
  // A pinned run (a `run=` link) shows none: the view would ask GFS for that run.
  expect(link('icon-eu', 47, { run: 'icon-eu-build' })).toBeNull();
  network.online.value = false;
  expect(link('icon-eu', 47)).toBeNull();
  network.online.value = true;
});

it('ends an Auto Clock in the next model Auto ranks on the link day, else in the GFS link', () => {
  expect(link('icon-ch1', 47, { auto: 'icon-ch2' })).toEqual({ name: 'ICON-CH2', outlook: false });
  // Without GFS's outlook, the next model still shows.
  expect(link('icon-ch1', 47, { auto: 'icon-ch2', outlook: false })).toEqual({ name: 'ICON-CH2', outlook: false });
  expect(link('icon-ch2', 47, { auto: DEFAULT_MODEL })).toEqual(GFS);
  expect(link('icon-ch2', 47, { auto: null })).toEqual(GFS);
  expect(link('icon-ch1', 47, { auto: 'icon-ch2', run: 'icon-ch1-build' })).toBeNull();
  network.online.value = false;
  expect(link('icon-ch1', 47, { auto: 'icon-ch2' })).toBeNull();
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

it('forwards effective slate theme and raw opacityTheme to channels while Satellite is active', () => {
  let cur = { theme: 'stone', satelliteActive: true, liftVisible: true, cloudsVisible: false, ridge: false, xcDistance: false };
  const updates: unknown[] = [];
  const ctx = {
    store: { writer: {}, view: {} }, state: { selectingOverlay: true },
    live: { channels: [{ update: (v: unknown) => updates.push(v), clear() {}, destroy() {} }] },
    intent: () => cur
  } as unknown as PreviewContext;
  const ops = createDisplayOps(ctx, {} as PreviewOps);
  ops.syncChannels();
  expect(updates[0]).toMatchObject({ theme: 'slate', opacityTheme: 'stone', satelliteActive: true });
  cur = { ...cur, satelliteActive: false };
  ops.syncChannels();
  expect(updates[1]).toMatchObject({ theme: 'stone', satelliteActive: false });
  expect((updates[1] as { opacityTheme?: string }).opacityTheme).toBeUndefined();
});

it('pauses wind and marks channels occluded while Snowglobe is open without altering rainVisible or pilot windPaused', () => {
  let cur = { theme: 'stone', satelliteActive: false, liftVisible: true, cloudsVisible: true, rainVisible: true, windPaused: false, ridge: false, xcDistance: false };
  const updates: Record<string, unknown>[] = [];
  const ctx = {
    store: { writer: {}, view: {} }, state: { selectingOverlay: true },
    live: { channels: [{ update: (v: Record<string, unknown>) => updates.push(v), clear() {}, destroy() {} }] },
    intent: () => cur
  } as unknown as PreviewContext;
  const ops = createDisplayOps(ctx, {} as PreviewOps);
  try {
    snowglobeOpen.value = true;
    ops.syncChannels();
    expect(updates.at(-1)).toMatchObject({ windPaused: true, occluded: true, rainVisible: true });

    snowglobeOpen.value = false;
    ops.syncChannels();
    expect(updates.at(-1)).toMatchObject({ windPaused: false, rainVisible: true });
    expect(updates.at(-1)!.occluded).toBeUndefined();

    // Closing Snowglobe preserves the pilot's own paused / reduced-motion wind preference.
    cur = { ...cur, windPaused: true };
    snowglobeOpen.value = true;
    ops.syncChannels();
    expect(updates.at(-1)).toMatchObject({ windPaused: true, occluded: true, rainVisible: true });

    snowglobeOpen.value = false;
    ops.syncChannels();
    expect(updates.at(-1)).toMatchObject({ windPaused: true, rainVisible: true });
    expect(updates.at(-1)!.occluded).toBeUndefined();
  } finally {
    resetSnowglobeState();
  }
});
