import { describe, expect, it, vi } from 'vitest';
import * as packStore from './store';
import { servedBuilds, type Pack, type PackBuild } from './store';
import { SITE_TILES } from '@av/client/site-version';
import type { PacksState } from './session';
import { covering, fallbackCycle, listOrder, nextExpiry, packStatus } from './status';

describe('fallbackCycle', () => {
  const now = Date.parse('2026-12-03T14:00:00.000Z');
  const build = (patch: Partial<PackBuild>): PackBuild => ({
    model: 'gfs', buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z', throughMs: now + 86_400_000, held: true, ...patch
  });
  const pack = (id: string, builds: PackBuild[]): Pack => ({ id, name: id, bounds: [0, 0, 1, 1], detail: [], createdAt: 0, builds });

  it('returns the pack cycle only when its live model differs from the globally served build', () => {
    const gfs00 = build({ buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z' });
    const gfs12 = build({ buildId: 'gfs-12z', cycle: '2026-12-03T12:00:00.000Z' });
    const launchA = pack('site:a', [gfs00]), launchB = pack('site:b', [gfs00]), route = pack('route', [gfs12]);
    const all = [launchA, launchB, route];
    expect(fallbackCycle(launchA, all, now)).toBeNull();
    expect(fallbackCycle(route, all, now)).toBe('12Z');
    // A refreshed pack that still holds the served run beside the newer one is not on fallback.
    const refreshed = pack('refreshed', [gfs00, gfs12]);
    expect(fallbackCycle(refreshed, [launchA, launchB, refreshed], now)).toBeNull();
    // Expired or unheld builds produce no fallback cycle.
    expect(fallbackCycle(pack('expired', [build({ throughMs: now - 3_600_001 })]), all, now)).toBeNull();
  });

  it('reports the fallback cycle for multi-model packs when one model matches served and another falls back', () => {
    const gfs00 = build({ model: 'gfs', buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z' });
    const gfs12 = build({ model: 'gfs', buildId: 'gfs-12z', cycle: '2026-12-03T12:00:00.000Z' });
    const icon00 = build({ model: 'icon-eu', buildId: 'icon-00z', cycle: '2026-12-03T00:00:00.000Z' });
    const icon06 = build({ model: 'icon-eu', buildId: 'icon-06z', cycle: '2026-12-03T06:00:00.000Z' });
    const launchA = pack('site:a', [gfs00, icon00]), launchB = pack('site:b', [gfs00, icon00]);
    // Multi-model route pack: icon-eu matches served 00Z, but gfs holds fallback 12Z.
    const mixed = pack('route', [icon00, gfs12]);
    expect(fallbackCycle(mixed, [launchA, launchB, mixed], now)).toBe('12Z');
    // Both models match served: no fallback label.
    expect(fallbackCycle(launchA, [launchA, launchB, mixed], now)).toBeNull();
    // Both models differ from served: picks the newest fallback cycle.
    const bothFallback = pack('route-both', [icon06, gfs12]);
    expect(fallbackCycle(bothFallback, [launchA, launchB, bothFallback], now)).toBe('12Z');
    // Threading a precomputed served map produces identical results without recomputing servedBuilds.
    const served = servedBuilds([launchA, launchB, mixed], now);
    const spy = vi.spyOn(packStore, 'servedBuilds');
    try {
      expect(fallbackCycle(mixed, [launchA, launchB, mixed], now)).toBe('12Z');
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockClear();
      expect(fallbackCycle(mixed, [launchA, launchB, mixed], now, served)).toBe('12Z');
      expect(fallbackCycle(launchA, [launchA, launchB, mixed], now, served)).toBeNull();
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });
});

describe('status', () => {
  const now = Date.parse('2026-12-03T14:00:00.000Z'), tag = 'air-1';
  const held: PackBuild = { model: 'gfs', buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z', throughMs: now + 86_400_000, held: true, verified: true };
  const whole = (id: string, bounds: Pack['bounds'], createdAt = 0): Pack =>
    ({ id, name: id, bounds, detail: [], createdAt, builds: [held], whole: true, airspaceTag: tag, siteVersion: SITE_TILES.version });
  const empty = (id: string, bounds: Pack['bounds'], createdAt = 0): Pack => ({ id, name: id, bounds, detail: [], createdAt, builds: [] });
  const state = (packs: Pack[], patch: Partial<PacksState> = {}): PacksState =>
    ({ packs, active: null, pass: null, busy: false, failed: null, usage: null, quota: null, persisted: null, ...patch });
  const served = servedBuilds([whole('a', [0, 0, 1, 1])], now);

  it('reads whole only with a serving worker and the current airspace', () => {
    const a = whole('a', [0, 0, 1, 1]), list = state([a]);
    expect(packStatus(a, list, now, served, true, tag)).toBe('whole');
    expect(packStatus(a, list, now, served, false, tag)).toBe('stopped');
    expect(packStatus(a, list, now, served, true, 'air-2')).toBe('stopped');
    expect(packStatus(a, state([a], { busy: true }), now, served, false, tag)).toBe('waiting');
    expect(packStatus(a, state([a], { busy: true, active: { id: 'a', done: 0, total: 0 } }), now, served, true, tag)).toBe('active');
  });

  it('lists downloading, waiting, stopped, then whole areas, newest first within each', () => {
    const status = { a: 'whole', b: 'stopped', c: 'active', d: 'stopped', e: 'waiting' } as const;
    const packs = (['a', 'b', 'c', 'd', 'e'] as const).map((id, index) => empty(id, [0, 0, 1, 1], index));
    expect(listOrder(packs, pack => status[pack.id as keyof typeof status]).map(pack => pack.id)).toEqual(['c', 'e', 'd', 'b', 'a']);
  });

  it('says what covers a frame: its pressed pack, a covering area short of whole, or whole areas together', () => {
    const frame: Pack['bounds'] = [0.2, 0.2, 1.8, 0.8];
    const left = whole('left', [0, 0, 1, 1]), right = whole('right', [1, 0, 2, 1]), both = state([left, right]);
    expect(covering(both, frame, null, now, served, true, tag)).toEqual({ status: 'whole' });
    expect(covering(both, frame, null, now, served, false, tag)).toBeNull();
    expect(covering(state([left]), frame, null, now, served, true, tag)).toBeNull();
    // Pressed and not listed yet; pressed and listed; a press for another frame.
    expect(covering(state([]), frame, { frame: frame.join(), id: 'new' }, now, served, true, tag)).toEqual({ status: 'waiting' });
    const pressed = empty('new', frame);
    expect(covering(state([pressed], { busy: true }), frame, { frame: frame.join(), id: 'new' }, now, served, true, tag)).toEqual({ pack: pressed, status: 'waiting' });
    expect(covering(state([]), frame, { frame: '0,0,1,1', id: 'new' }, now, served, true, tag)).toBeNull();
    // An area around the frame that never held a run, or downloads; a held one that stopped short covers only while busy.
    const around = empty('around', [0, 0, 2, 1]);
    expect(covering(state([around]), frame, null, now, served, true, tag)).toEqual({ pack: around, status: 'stopped' });
    const short = { ...whole('short', [0, 0, 2, 1]), whole: false };
    expect(covering(state([short]), frame, null, now, served, true, tag)).toBeNull();
    expect(covering(state([short], { busy: true }), frame, null, now, served, true, tag)).toEqual({ pack: short, status: 'waiting' });
  });

  it('finds the next past or expiry boundary', () => {
    expect(nextExpiry([], now)).toBeNull();
    expect(nextExpiry([whole('a', [0, 0, 1, 1])], now)).toBe(held.throughMs + 1);
    expect(nextExpiry([{ ...empty('b', [0, 0, 1, 1]), builds: [{ ...held, held: false, throughMs: now + 5 }] }], now)).toBe(now + 5);
    expect(nextExpiry([{ ...empty('c', [0, 0, 1, 1]), builds: [{ ...held, throughMs: now - 1_800_000 }] }], now)).toBe(now + 1_800_000);
  });

  it('wakes once when a held route cap ends before the rest of its forecast', () => {
    const routeDays = { held: 1, total: 3, throughMs: now + 500 };
    const builds = [
      { ...held, routeDays },
      { ...held, held: false, throughMs: held.throughMs + 100, routeDays: { ...routeDays, throughMs: now + 100 } }
    ];
    const packs = [{ ...whole('route', [0, 0, 1, 1]), builds }];
    expect(nextExpiry(packs, now)).toBe(routeDays.throughMs);
    expect(nextExpiry(packs, routeDays.throughMs)).toBe(held.throughMs + 1);
  });
});
