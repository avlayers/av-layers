import { describe, expect, it } from 'vitest';
import { FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, launchFit } from './launch-fit';

/** Good from the south-west (index 5), possible either side. */
const sw = { wind: 2 << 10 | 1 << 8 | 1 << 12 };
const at = (kmh: number, fromDeg: number) => ({ mps: kmh / 3.6, fromDeg });

describe('launchFit', () => {
  it.each([
    ['good sector', at(15, 225), null, FIT_ON],
    ['good sector edge', at(15, 247), null, FIT_ON],
    ['possible sector past the edge', at(15, 248), null, FIT_CROSS],
    ['behind the launch', at(15, 45), null, FIT_OFF],
    ['too strong from the good sector', at(25, 225), null, FIT_OFF],
    ['light breeze from behind', at(9, 45), null, FIT_PLAIN],
    ['calm from the good sector', at(3, 225), null, FIT_PLAIN],
    ['light from the good sector', at(5, 225), null, FIT_ON],
    ['lee: strong wind over the back aloft', at(10, 225), at(20, 45), FIT_OFF],
    ['crosswind aloft is no lee', at(10, 225), at(30, 180), FIT_ON],
    ['no wind', null, null, FIT_PLAIN]
  ] as const)('%s', (_, ground, aloft, fit) => {
    expect(launchFit(sw, ground, aloft)).toBe(fit);
  });

  it('wraps north and caps terrain-estimated sectors at cross', () => {
    expect(launchFit({ wind: 2 }, at(15, 355), null)).toBe(FIT_ON);
    expect(launchFit({ wind: 2, windEstimated: true }, at(15, 5), null)).toBe(FIT_CROSS);
    expect(launchFit({}, at(15, 5), null)).toBe(FIT_PLAIN);
  });
});
