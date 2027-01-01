import { describe, expect, it } from 'vitest';
import { arrivalAt, arrivalStops } from '@av/tokens/arrival';
import { arrivalColour, lowM } from './glide-scale';

describe('arrival ramp', () => {
  it('turns orange at the clearance a glide keeps', () => {
    const stop = arrivalStops.find(({ at }) => at === arrivalAt(lowM));
    expect(stop && [stop.r, stop.g, stop.b]).toEqual([255, 158, 25]);
  });
  it('runs from red at the ground to violet at the top', () => {
    expect([arrivalColour(0), arrivalColour(5000)]).toEqual(['rgb(187 18 46)', 'rgb(80 53 165)']);
  });
});
