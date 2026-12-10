import { describe, expect, it } from 'vitest';
import { FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, launchFit } from './launch-fit';

/** Good from the south-west (index 5), possible either side. */
const sw = { wind: 2 << 10 | 1 << 8 | 1 << 12 };
const at = (kmh: number, fromDeg: number) => ({ mps: kmh / 3.6, fromDeg });

describe('launchFit', () => {
  const calm = at(5, 225);
  it.each([
    ['good sector', at(15, 225), calm, FIT_ON],
    ['good sector edge', at(15, 247), calm, FIT_ON],
    ['possible sector past the edge', at(15, 248), calm, FIT_CROSS],
    ['behind the launch', at(15, 45), calm, FIT_OFF],
    ['too strong from the good sector', at(28, 225), calm, FIT_OFF],
    ['rough air aloft from the good sector', at(15, 225), at(35, 225), FIT_OFF],
    ['light breeze from behind', at(9, 45), calm, FIT_PLAIN],
    ['calm from the good sector', at(5, 225), calm, FIT_PLAIN],
    ['lee: wind over the back aloft', at(10, 225), at(20, 45), FIT_OFF],
    ['crosswind aloft is no lee', at(10, 225), at(30, 180), FIT_ON],
    ['no wind aloft caps at cross', at(15, 225), null, FIT_CROSS],
    ['no wind', null, null, FIT_PLAIN]
  ] as const)('%s', (_, ground, aloft, fit) => {
    expect(launchFit(sw, ground, aloft)).toBe(fit);
  });

  it('wraps north, and gives terrain-estimated and all-round sectors no direction verdict', () => {
    expect(launchFit({ wind: 2 }, at(15, 355), calm)).toBe(FIT_ON);
    expect(launchFit({ wind: 2, windEstimated: true }, at(15, 5), calm)).toBe(FIT_CROSS);
    expect(launchFit({ wind: 2, windEstimated: true }, at(15, 180), at(25, 180))).toBe(FIT_PLAIN);
    expect(launchFit({ wind: 0xaaaa }, at(15, 90), calm)).toBe(FIT_PLAIN);
    expect(launchFit({ wind: 0xaaaa }, at(30, 90), calm)).toBe(FIT_OFF);
    expect(launchFit({}, at(15, 5), calm)).toBe(FIT_PLAIN);
  });

  it('caps a launch at cross from a 30 km/h gust and turns it off from 36 km/h', () => {
    const fit = (gust?: number) => launchFit(sw, at(15, 225), calm, gust);
    expect([fit(), fit(29.9), fit(30), fit(35.9), fit(36)]).toEqual([FIT_ON, FIT_ON, FIT_CROSS, FIT_CROSS, FIT_OFF]);
    expect(launchFit(sw, at(15, 248), calm, 29.9)).toBe(FIT_CROSS);
    expect(launchFit(sw, at(5, 225), calm, 36)).toBe(FIT_OFF);
    expect(launchFit({}, at(15, 225), calm, 36)).toBe(FIT_PLAIN);
  });

  it('keeps an unread gust at best cross, never on', () => {
    expect(launchFit(sw, at(15, 225), calm, null)).toBe(FIT_CROSS);
    expect(launchFit(sw, at(15, 248), calm, null)).toBe(FIT_CROSS);
    expect(launchFit(sw, at(5, 225), calm, null)).toBe(FIT_PLAIN);
    expect(launchFit(sw, at(15, 45), calm, null)).toBe(FIT_OFF);
  });

  it('leaves all-round and terrain-estimated launches unchanged by a 30-35 km/h gust, off from 36', () => {
    const all = { wind: 0xaaaa }, guessed = { wind: 2, windEstimated: true as const };
    expect([30, 35.9, 36].map(gust => launchFit(all, at(15, 90), calm, gust))).toEqual([FIT_PLAIN, FIT_PLAIN, FIT_OFF]);
    expect([30, 35.9, 36].map(gust => launchFit(guessed, at(15, 5), calm, gust))).toEqual([FIT_CROSS, FIT_CROSS, FIT_OFF]);
    expect([30, 35.9, 36].map(gust => launchFit(guessed, at(15, 180), calm, gust))).toEqual([FIT_PLAIN, FIT_PLAIN, FIT_OFF]);
  });
});
