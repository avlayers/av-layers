import { describe, expect, it } from 'vitest';
import { routeSampleValues, type RouteSampleValues } from '@av/client';
import { condition, hazardRuns } from '@av/client/route/reading';
import type { RouteSample } from '@av/client/route/model';
import { SUPPORT_CUMULUS } from '@av/contracts';
import { CLIMB_BANDS, climbBandForNet, thermalVelocityForNetClimb } from '@av/contracts/units';
import { starReasonCode } from '@av/soaring';
import { CONDITION_COLOUR, segmentColour } from './route-colour';

const value = (over: Partial<RouteSampleValues> = {}): RouteSampleValues => ({
  covered: true, noLift: false, night: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null, ...over
});
const sample = (atM: number, leg = 0): RouteSample => ({ atM, lat: 0, lon: atM / 111_000, leg, etaMs: 0, frame: 'f' });

describe('route line colours', () => {
  it('colours route map segments from accessible subcloud climb while keeping missing-DEM and hazard overlays (#695)', () => {
    const cell = (v: number, support = 0) => ({ value: v, status: 'valid' as const, support, interpolated: false, surfaceId: 'gfs-native' });
    const zeroStarCloudLow = starReasonCode({ status: 'valid', stars: 0, factor: 'cloud-too-low', checks: 0, flags: 0 })!;

    // 1. Cloud base meets terrain: ground 400 m, dry top 2,400 m, SUPPORT_CUMULUS surface-lcl-msl = 400 m, w* = 2.25 m/s.
    const cloudOnGround = routeSampleValues({ layers: {
      'usable-lift-msl': cell(2400), 'usable-lift-agl': cell(2000),
      'thermal-velocity': cell(2.25, SUPPORT_CUMULUS),
      'surface-lcl-msl': cell(400),
      'star-rating': cell(0), 'star-rating-reason': cell(zeroStarCloudLow)
    } } as never);
    expect(cloudOnGround).toMatchObject({ covered: true, noLift: false, cloudBaseM: 400, wStarMps: 2.25, climbMps: null, hazard: null });
    expect(condition(cloudOnGround, 400)).toBe('low');
    expect(segmentColour(cloudOnGround, condition(cloudOnGround, 400))).toBe(CONDITION_COLOUR.nolift);
    expect(segmentColour(cloudOnGround, condition(cloudOnGround, 400))).not.toBe(CLIMB_BANDS[3].color);
    expect(segmentColour(cloudOnGround, condition(cloudOnGround, 400))).not.toBe(CLIMB_BANDS[0].color);

    // 2. Shallow subcloud cap: climbMps = 0.40 m/s under w* with 2.94 m/s dry peak colours as Zero-sink (#3b82c4).
    const shallowCap = value({ wStarMps: thermalVelocityForNetClimb(2.94), climbMps: 0.40, cloudBaseM: 700 });
    expect(segmentColour(shallowCap, condition(shallowCap, 400))).toBe(CLIMB_BANDS[0].color);
    expect(segmentColour(shallowCap, condition(shallowCap, 400))).toBe(climbBandForNet(0.40)!.color);

    // 3. Missing coverage / hazard-data-missing emit 'none'; unknown DEM (NaN) retains climbBandForNet; night/nolift dashes grey.
    expect(segmentColour(null, 'none')).toBe('none');
    expect(segmentColour(value({ covered: false }), 'none')).toBe('none');
    expect(segmentColour(value({ covered: true, hazard: 'hazard-data-missing', climbMps: 2.5 }), 'none')).toBe('none');
    const goodClimb = value({ climbMps: 2.0 });
    expect(condition(goodClimb, Number.NaN)).toBe('none');
    expect(segmentColour(goodClimb, condition(goodClimb, Number.NaN))).toBe(climbBandForNet(2.0)!.color);
    const postSunset = value({ night: true, climbMps: 2.0 });
    expect(segmentColour(postSunset, condition(postSunset, 400))).toBe(CONDITION_COLOUR.nolift);
    // Nighttime hazard with residual positive climbMps still renders dashed nolift under the red hazard overlay.
    const nightStorm = value({ night: true, hazard: 'storm', climbMps: 2.0 });
    expect(condition(nightStorm, 400)).toBe('hazard');
    expect(segmentColour(nightStorm, condition(nightStorm, 400))).toBe(CONDITION_COLOUR.nolift);
    expect(segmentColour(value({ climbMps: 0 }), 'weak')).toBe(CONDITION_COLOUR.nolift);

    // 4. Uncovered hazard emits 'none' for base climb while hazardRuns still emits its red overlay stretch.
    const uncoveredHazard = value({ covered: false, hazard: 'unknown', climbMps: null });
    expect(segmentColour(uncoveredHazard, condition(uncoveredHazard, 400))).toBe('none');
    expect(hazardRuns([sample(0), sample(10_000)], [goodClimb, uncoveredHazard], 10_000)).toEqual([[5000, 10_000]]);
  });

  it('draws advisories in the warning tier', () => {
    expect(CONDITION_COLOUR.advisory).toBe('var(--av-warn)');
  });
});
