import { describe, expect, it } from 'vitest';
import { KREUZJOCH, NEDER, TELFES } from '../test/zones.ts';
import { distance, latLon } from './geo.ts';
import { decodeLine, encodeLine, encodePoints } from './polyline.ts';

const LINE = [KREUZJOCH, NEDER, TELFES] as const;
describe('routes as text', () => {
  const places = LINE.map(latLon);
  it('are the same after encoding and decoding', () => {
    const back = decodeLine(encodePoints(LINE))!;
    expect(back).toHaveLength(3);
    back.forEach((at, i) => expect(distance(at, LINE[i]!)).toBeLessThan(2));
    expect(encodeLine(places)).toBe(encodePoints(LINE));
  });
  it('are null for text that is not a route', () => {
    const nowhere = encodePoints([KREUZJOCH, KREUZJOCH]);
    for (const text of ['', '%', 'zzzzzzzz~~~~', '_p~iF', nowhere]) expect(decodeLine(text), text).toBeNull();
  });
});
