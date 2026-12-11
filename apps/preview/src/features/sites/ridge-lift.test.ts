import { describe, expect, it } from 'vitest';
import { FIT_OFF, launchFit } from './launch-fit';
import { soarable } from './ridge-lift';
import type { RidgeTerrain } from './ridge-terrain';

const cliff: RidgeTerrain = { zc: 100, coast: true, faces: [{ alphaDeg: 270, thetaDeg: 30, reliefM: 100 }] };
const knife: RidgeTerrain = { zc: 100, coast: true, faces: [{ alphaDeg: 90, thetaDeg: 30, reliefM: 100 }, { alphaDeg: 270, thetaDeg: 30, reliefM: 100 }] };
/** W good, SW and NW possible. */
const W_GOOD = { wind: 2 << 12 | 1 << 10 | 1 << 14 };
const w = (kmh: number, fromDeg = 270) => ({ mps: kmh / 3.6, fromDeg });

describe('soarable', () => {
  it.each([
    ['onto the face in range', w(15), w(18), 20, true],
    ['12 km/h', w(12), w(18), 20, true],
    ['18 km/h', w(18), w(18), 20, true],
    ['too light', w(11.9), w(18), 20, false],
    ['too strong', w(18.1), w(18), 20, false],
    ['40° off the face', w(15, 310), w(18, 310), 20, true],
    ['41° off the face', w(15, 311), w(18, 311), 20, false],
    ['offshore', w(15, 90), w(18, 90), 20, false],
    ['gust unread', w(15), w(18), null, false],
    ['wind aloft unread', w(15), null, 20, false],
    ['rough aloft (launch fit off)', w(15), w(36), 20, false],
    ['gusting 36 (launch fit off)', w(15), w(18), 36, false]
  ] as const)('%s', (_, ground, aloft, gust, expected) => {
    expect(soarable(W_GOOD, cliff, ground, aloft, gust)).toBe(expected);
  });

  it('reads either face of a knife-edge', () => {
    expect([soarable({}, knife, w(15, 90), w(18, 90), 20), soarable({}, knife, w(15, 270), w(18, 270), 20), soarable({}, knife, w(15, 0), w(18, 0), 20)]).toEqual([true, true, false]);
  });

  it('takes a face the catalogue lists only as possible, where launch fit says cross', () => {
    expect(soarable(W_GOOD, cliff, w(15, 300), w(18, 300), 20)).toBe(true);
  });

  it('is never soarable where launch fit is off', () => {
    const grid = [0, 5, 9, 12, 15, 18, 22, 30, 36].flatMap(kmh => [0, 90, 180, 250, 270, 290].map(from => w(kmh, from)));
    let count = 0;
    for (const ground of grid) for (const aloft of [w(10), w(20, 90), w(36)]) for (const gust of [25, 36]) {
      const yes = soarable(W_GOOD, cliff, ground, aloft, gust);
      if (launchFit(W_GOOD, ground, aloft, gust) === FIT_OFF) expect(yes).toBe(false);
      count += +yes;
    }
    expect(count).toBeGreaterThan(0);
  });
});
