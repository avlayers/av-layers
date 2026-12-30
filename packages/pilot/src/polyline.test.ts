import { describe, expect, it } from 'vitest';
import { KREUZJOCH, NEDER, TELFES } from '../test/zones.ts';
import { distance, latLon, WORLD } from './geo.ts';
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
    const polar = [
      encodeLine([
        { lat: 90, lon: 0 },
        { lat: 89.9, lon: 0 }
      ]),
      encodeLine([
        { lat: -90, lon: 0 },
        { lat: -89.9, lon: 0 }
      ]),
      encodeLine([
        { lat: 85.0001, lon: 0 },
        { lat: 84.9, lon: 0 }
      ]),
      encodeLine([
        { lat: -85.0001, lon: 0 },
        { lat: -84.9, lon: 0 }
      ]),
      encodeLine([
        { lat: 47, lon: 180.0001 },
        { lat: 47.01, lon: 180 }
      ])
    ];
    for (const text of ['', '%', 'zzzzzzzz~~~~', '_p~iF', nowhere, ...polar]) expect(decodeLine(text), text).toBeNull();
  });
  it('accept points on the 85 degree map boundary as finite world coordinates', () => {
    for (const edge of [
      [
        { lat: 85, lon: 0 },
        { lat: 84.99, lon: 0 }
      ],
      [
        { lat: -85, lon: 0 },
        { lat: -84.99, lon: 0 }
      ]
    ]) {
      const decoded = decodeLine(encodeLine(edge));
      expect(decoded).not.toBeNull();
      for (const [x, y] of decoded!) {
        expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(WORLD);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(WORLD);
      }
    }
  });
});
