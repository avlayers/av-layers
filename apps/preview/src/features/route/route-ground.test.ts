import { describe, expect, it } from 'vitest';
import { groundPixels } from './route-ground';
import { cumulativeM, pointAlong } from './route-model';

describe('groundPixels', () => {
  it('reads a long route at one zoom within the tile budget', () => {
    const route = [{ lat: -44.7, lon: 169.13 }, { lat: -44.25, lon: 169.8 }, { lat: -43.98, lon: 170.45 }, { lat: -44.55, lon: 170.2 }, { lat: -44.7, lon: 169.2 }];
    const along = cumulativeM(route), points = Array.from({ length: 200 }, (_, i) => pointAlong(route, along, along.at(-1)! * i / 199));
    const keys = new Set(groundPixels(points, 11).map(p => p.key));
    expect(keys.size).toBeLessThanOrEqual(16);
    expect(new Set([...keys].map(key => key.split('/')[0]))).toEqual(new Set(['10']));
  });
});
