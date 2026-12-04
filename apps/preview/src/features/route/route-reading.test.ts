import { usableCeilingM, type RouteSampleValues } from '@av/client';
import { describe, expect, it } from 'vitest';
import { clearedGround, condition, conditionRuns, legWinds, verdict } from './route-reading';
import type { RouteSample } from './route-model';

const value = (over: Partial<RouteSampleValues> = {}): RouteSampleValues => ({
  covered: true, noLift: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null, ...over
});
const sample = (atM: number, leg = 0): RouteSample => ({ atM, lat: 0, lon: atM / 111_000, leg, etaMs: 0, frame: 'f' });

describe('route reading', () => {
  it('holds the ceiling under cloud base', () => {
    expect(usableCeilingM(value({ cloudBaseM: 1800 }))).toBe(1800);
    expect(usableCeilingM(value())).toBe(2000);
    expect(usableCeilingM(null)).toBeNull();
  });

  it('classifies a sample, worst first', () => {
    expect(condition(value({ hazard: 'storm' }), 500)).toBe('hazard');
    expect(condition(value({ hazard: 'hazard-data-missing' }), 500)).toBe('good');
    expect(condition(value({ covered: false }), 500)).toBe('none');
    expect(condition(value({ noLift: true, liftMslM: null }), 500)).toBe('nolift');
    expect(condition(value(), 1700)).toBe('low');
    expect(condition(value({ climbMps: 0.5 }), 500)).toBe('weak');
    expect(condition(value({ climbMps: 0.8 }), 500)).toBe('good');
    expect(condition(value(), Number.NaN)).toBe('good');
  });

  it('names the worst thing on the route', () => {
    const calm = [{ along: 0, towardDeg: 0, speedMps: 0 }];
    const two = [sample(0), sample(10_000)], three = [sample(0), sample(5000), sample(10_000)];
    expect(verdict(two, [value(), value({ hazard: 'gusts' })], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'hazard', factor: 'gusts' });
    expect(verdict(two, [value(), value()], [500, 500], [calm[0]!, { along: -6, towardDeg: 270, speedMps: 6 }], 10_000, 20 / 3.6)).toEqual({ kind: 'headwind', leg: 1, mps: -6 });
    expect(verdict(two, [value({ cloudBaseM: 1600 }), value()], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'ceiling', m: 1600 });
    // The final glide lands: the goal's ceiling limits nothing.
    expect(verdict(two, [value(), value({ cloudBaseM: 1600 })], [500, 500], calm, 10_000, 20 / 3.6)).toEqual(verdict(two, [value(), value()], [500, 500], calm, 10_000, 20 / 3.6));
    expect(verdict(three, [value({ climbMps: 0.4 }), value({ climbMps: 0.4 }), value()], [0, 0, 0], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'weak' });
    expect(verdict(two, [null, null], [0, 0], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'none' });
    expect(verdict(two, [value({ noLift: true, liftMslM: null }), value()], [0, 0], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'nolift' });
    expect(verdict(two, [value(), value()], [1700, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'low', clearanceM: 300 });
    // The same headwind is named at 20 km/h cruise and not at 40, where it costs less than half.
    const slow = [calm[0]!, { along: -4, towardDeg: 270, speedMps: 4 }];
    expect(verdict(two, [value(), value()], [500, 500], slow, 10_000, 20 / 3.6).kind).toBe('headwind');
    expect(verdict(two, [value(), value()], [500, 500], slow, 10_000, 40 / 3.6).kind).toBe('ceiling');
  });

  it('reads a spreading-out sky as weak lift, and a short low pass as low', () => {
    expect(condition(value({ overdeveloped: true }), 0)).toBe('weak');
    const many = Array.from({ length: 41 }, (_, i) => sample(i * 1000));
    const values = many.map(() => value());
    expect(verdict(many, values, many.map((_, i) => i === 20 ? 1800 : 0), [{ along: 0, towardDeg: 0, speedMps: 0 }], 40_000, 20 / 3.6).kind).toBe('low');
  });

  it('ignores a stretch too short to matter', () => {
    const many = Array.from({ length: 41 }, (_, i) => sample(i * 1000));
    const values = many.map((_, i) => i === 20 ? value({ noLift: true, liftMslM: null }) : value());
    expect(verdict(many, values, many.map(() => 0), [{ along: 0, towardDeg: 0, speedMps: 0 }], 40_000, 20 / 3.6).kind).toBe('ceiling');
  });

  it('averages each leg\'s wind along its course', () => {
    // A west wind over an eastbound leg is a tailwind.
    const legs = legWinds([{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }], [sample(0), sample(50_000)], [value({ windFromDeg: 270, windMps: 5 }), value({ windFromDeg: 270, windMps: 5 })]);
    expect(legs[0]!.along).toBeCloseTo(5);
    expect(legs[0]!.towardDeg).toBeCloseTo(90);
  });

  it('merges neighbouring samples into runs', () => {
    expect(conditionRuns([sample(0), sample(1000), sample(2000)], ['good', 'good', 'hazard'], 2000)).toEqual([[0, 1500, 'good'], [1500, 2000, 'hazard']]);
  });

  it('clears no ground at the goal, whatever the rounding of its distance', () => {
    for (let lengthM = 1000.3; lengthM < 200_000; lengthM *= 1.37) {
      const groundAt = Array.from({ length: 200 }, (_, i) => lengthM * i / 199), ground = groundAt.map(() => 500);
      expect([clearedGround(groundAt, ground, lengthM), clearedGround(groundAt, ground, lengthM * 9 / 9), clearedGround(groundAt, ground, lengthM / 2)]).toEqual([NaN, NaN, 500]);
    }
  });
});
