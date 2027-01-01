import { describe, expect, it } from 'vitest';
import { ARRIVAL_TOP_M, arrivalAt, arrivalRamp, arrivalStops } from '@av/tokens/arrival';
import { sampleStops } from '../../themes/palette';
import { arrivalColour, lowM } from './glide-scale';

describe('arrival ramp', () => {
  it('turns orange at the clearance a glide keeps', () => {
    const stop = arrivalStops.find(({ at }) => at === arrivalAt(lowM));
    expect(stop && [stop.r, stop.g, stop.b]).toEqual([255, 158, 25]);
  });
  it('samples the stops at each metre as the map ramps do', () => {
    const each = new Uint8Array((ARRIVAL_TOP_M + 1) * 4);
    for (let m = 0; m <= ARRIVAL_TOP_M; m++) sampleStops(arrivalStops, arrivalAt(m), each, m * 4);
    expect(arrivalRamp()).toEqual(each);
  });
  it('runs from red at the ground to violet at the top', () => {
    expect([arrivalColour(0), arrivalColour(5000)]).toEqual(['rgb(187 18 46)', 'rgb(80 53 165)']);
  });
});
