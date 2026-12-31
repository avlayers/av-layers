import { describe, expect, it } from 'vitest';
import { decodePolyline, encodePolyline, encodeSigned } from './polyline.ts';

describe('encoded polylines', () => {
  const line = [{ lat: 38.5, lon: -120.2 }, { lat: 40.7, lon: -120.95 }, { lat: 43.252, lon: -126.453 }], text = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';

  it('writes and reads Google polylines as deltas from the point before', () => {
    expect(encodePolyline(line)).toBe(text);
    expect(decodePolyline(text)).toEqual(line.flatMap(({ lat, lon }) => [lat * 1e5, lon * 1e5]).map(Math.round));
  });

  it('writes plain signed integers for XCTrack', () => {
    expect([0, 1, -1, 400].map(encodeSigned).join('')).toBe('?A@_X');
  });

  it('refuses letters outside the alphabet, a cut number and a number past 32 bits', () => {
    for (const bad of ['ab cd', '_p~iF~ps|U_ulLnnq', '~~~~~~~?']) expect(decodePolyline(bad), bad).toBeNull();
    expect(decodePolyline('')).toEqual([]);
  });
});
