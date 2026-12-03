import type { RouteSampleValues } from '@av/client';
import { describe, expect, it } from 'vitest';
import { ceilingM, condition, conditionRuns, legWinds, verdict } from './route-reading';
import type { RouteSample } from './route-model';

const value = (over: Partial<RouteSampleValues> = {}): RouteSampleValues => ({
  covered: true, noLift: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, windFromDeg: null, windMps: null, hazard: null, ...over
});
const sample = (atM: number, leg = 0): RouteSample => ({ atM, lat: 0, lon: atM / 111_000, leg, etaMs: 0, frame: 'f' });

describe('route reading', () => {
  it('holds the ceiling under cloud base', () => {
    expect(ceilingM(value({ cloudBaseM: 1800 }))).toBe(1800);
    expect(ceilingM(value())).toBe(2000);
    expect(ceilingM(null)).toBeNull();
  });

  it('classifies a sample, worst first', () => {
    expect(condition(value({ hazard: 'storm' }), 500)).toBe('hazard');
    expect(condition(value({ hazard: 'hazard-data-missing' }), 500)).toBe('good');
    expect(condition(value({ covered: false }), 500)).toBe('none');
    expect(condition(value({ noLift: true, liftMslM: null }), 500)).toBe('nolift');
    expect(condition(value(), 1700)).toBe('low');
    expect(condition(value({ climbMps: 0.5 }), 500)).toBe('weak');
    expect(condition(value(), Number.NaN)).toBe('good');
  });

  it('names the worst thing on the route', () => {
    const calm = [{ along: 0, towardDeg: 0, speedMps: 0 }];
    expect(verdict([value(), value({ hazard: 'gusts' })], [500, 500], calm)).toEqual({ kind: 'hazard', factor: 'gusts' });
    expect(verdict([value()], [500], [calm[0]!, { along: -6, towardDeg: 270, speedMps: 6 }])).toEqual({ kind: 'headwind', leg: 1, mps: -6 });
    expect(verdict([value(), value({ cloudBaseM: 1600 })], [500, 500], calm)).toEqual({ kind: 'ceiling', m: 1600 });
    expect(verdict([value({ climbMps: 0.4 }), value({ climbMps: 0.4 }), value()], [0, 0, 0], calm)).toEqual({ kind: 'weak' });
    expect(verdict([null], [0], calm)).toEqual({ kind: 'none' });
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
});
