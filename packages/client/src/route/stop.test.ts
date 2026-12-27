import { describe, expect, it } from 'vitest';
import type { RouteSample } from './model.ts';
import type { Condition } from './reading.ts';
import { firstStop } from './stop.ts';

// The Valais on a June day: noon UTC, plus a minute a km; sunset is about 19:20 UTC.
const NOON = Date.parse('2026-06-14T12:00:00Z'), DUSK = Date.parse('2026-06-14T20:00:00Z');
const at = (km: number, eta = NOON + km * 60_000, frame: string | null = 'f0'): RouteSample => ({ atM: km * 1000, lat: 46, lon: 8, leg: 0, etaMs: eta, frame });
const line = (kinds: Condition[], edit?: (sample: RouteSample, i: number) => RouteSample) => {
  const samples = kinds.map((_, i) => edit ? edit(at(i), i) : at(i));
  return firstStop(samples, kinds, (kinds.length - 1) * 1000);
};

describe('firstStop', () => {
  it('flies on across a gap under 2 km and stops at the start of a joined no-lift or unknown stretch of 2 km', () => {
    expect(line(['good', 'nolift', 'good', 'good', 'good'])).toBeNull();
    expect(line(['good', 'good', 'nolift', 'none', 'nolift', 'good'])).toEqual({ atM: 1500, why: 'no_lift' });
    expect(line(['good', 'none', 'none', 'nolift', 'good'])).toEqual({ atM: 500, why: 'unknown' });
  });

  it('stops where the wind stops progress, after dark and past the run, and those samples never start a joined stretch', () => {
    expect(line(['good', 'good', 'none', 'none', 'none'], (s, i) => i >= 2 ? { ...s, etaMs: Infinity } : s)).toEqual({ atM: 2000, why: 'wind_blocks' });
    expect(line(['good', 'good', 'none', 'none', 'none'], (s, i) => i >= 2 ? { ...s, frame: null } : s)).toEqual({ atM: 2000, why: 'past_run' });
    const samples = [0, 1, 2, 3].map(km => at(km));
    expect(firstStop(samples.map(s => s.atM >= 2000 ? { ...s, etaMs: DUSK } : s), ['good', 'good', 'none', 'none'], 3000)).toMatchObject({ atM: 2000, why: 'night' });
    expect(firstStop(samples, ['good', 'good', 'good', 'good'], 3000, { blockedAtM: 1200 })).toMatchObject({ atM: 1200, why: 'wind_blocks' });
  });

  it('names a tie by its order', () => {
    const samples = [0, 1, 2, 3, 4].map(km => at(km));
    expect(firstStop(samples.map(s => s.atM >= 2000 ? { ...s, etaMs: DUSK } : s), ['good', 'good', 'good', 'good', 'good'], 4000, { blockedAtM: 2000 })).toMatchObject({ why: 'wind_blocks' });
  });
});
