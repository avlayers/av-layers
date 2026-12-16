import { describe, expect, it } from 'vitest';
import { FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, launchFit, leeSide, tailWind } from './launch-fit';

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
    ['no wind aloft gives no green verdict', at(15, 225), null, FIT_PLAIN],
    ['no wind', null, null, FIT_PLAIN]
  ] as const)('%s', (_, ground, aloft, fit) => {
    expect(launchFit(sw, ground, aloft, 0)).toBe(fit);
  });

  it('wraps north, and gives terrain-estimated and all-round sectors no direction verdict', () => {
    expect(launchFit({ wind: 2 }, at(15, 355), calm, 0)).toBe(FIT_ON);
    expect(launchFit({ wind: 2, windEstimated: true }, at(15, 5), calm, 5)).toBe(FIT_CROSS);
    expect(launchFit({ wind: 2, windEstimated: true }, at(15, 180), at(25, 180))).toBe(FIT_PLAIN);
    expect(launchFit({ wind: 0xaaaa }, at(15, 90), calm)).toBe(FIT_PLAIN);
    expect(launchFit({ wind: 0xaaaa }, at(30, 90), calm)).toBe(FIT_OFF);
    expect(launchFit({}, at(15, 5), calm)).toBe(FIT_PLAIN);
  });

  it('caps a launch at cross from a 30 km/h gust and turns it off from 36 km/h', () => {
    const fit = (gust?: number) => launchFit(sw, at(15, 225), calm, gust);
    expect([fit(), fit(29.9), fit(30), fit(35.9), fit(36)]).toEqual([FIT_PLAIN, FIT_ON, FIT_CROSS, FIT_CROSS, FIT_OFF]);
    expect(launchFit(sw, at(15, 248), calm, 29.9)).toBe(FIT_CROSS);
    expect(launchFit(sw, at(5, 225), calm, 36)).toBe(FIT_OFF);
    expect(launchFit({}, at(15, 225), calm, 36)).toBe(FIT_PLAIN);
  });

  it.each([undefined, null, NaN])('withholds both green marks for a missing gust (%s)', gust => {
    expect(launchFit(sw, at(15, 225), calm, gust)).toBe(FIT_PLAIN);
    expect(launchFit(sw, at(15, 248), calm, gust)).toBe(FIT_PLAIN);
    expect(launchFit(sw, at(5, 225), calm, null)).toBe(FIT_PLAIN);
    expect(launchFit(sw, at(15, 45), calm, null)).toBe(FIT_OFF);
  });

  it('detects lee rotors on an east launch (045°–135°) and never promotes to green FIT_CROSS when aloft is null', () => {
    const east = { wind: 2 << 2 | 2 << 4 | 2 << 6 };
    expect(launchFit(east, at(8, 90), at(28, 270))).toBe(FIT_OFF);
    expect(launchFit(east, at(8, 90), null)).toBe(FIT_PLAIN);
    expect(launchFit(east, at(8, 90), at(28, 90), 0)).toBe(FIT_ON);
    // Ground-wind, gust and tailwind off checks stay intact when aloft is null.
    expect(launchFit(east, at(28, 90), null)).toBe(FIT_OFF);
    expect(launchFit(east, at(8, 90), null, 36)).toBe(FIT_OFF);
    expect(launchFit(east, at(12, 270), null)).toBe(FIT_OFF);
    // leeSide agrees with launchFit.
    expect(leeSide(east, at(28, 270))).toBe(true);
    expect(leeSide(east, at(28, 90))).toBe(false);
    expect(leeSide(east, null)).toBe(false);
    expect(leeSide({ ...east, windEstimated: true }, at(28, 270))).toBe(false);
  });

  it('leaves all-round and terrain-estimated launches unchanged by a 30-35 km/h gust, off from 36', () => {
    const all = { wind: 0xaaaa }, guessed = { wind: 2, windEstimated: true as const };
    expect([30, 35.9, 36].map(gust => launchFit(all, at(15, 90), calm, gust))).toEqual([FIT_PLAIN, FIT_PLAIN, FIT_OFF]);
    expect([30, 35.9, 36].map(gust => launchFit(guessed, at(15, 5), calm, gust))).toEqual([FIT_CROSS, FIT_CROSS, FIT_OFF]);
    expect([30, 35.9, 36].map(gust => launchFit(guessed, at(15, 180), calm, gust))).toEqual([FIT_PLAIN, FIT_PLAIN, FIT_OFF]);
  });

  it('withholds affirmative green fit for paragliding-excluded launch names', () => {
    for (const name of ['Yosemite (Glacier point) (no PG)', 'Fort Funston (no PG)', 'Ridge (HG only)', 'Cliff (no paragliding)']) {
      expect(launchFit({ ...sw, name }, at(15, 225), calm, 0)).toBe(FIT_PLAIN);
      expect(launchFit({ ...sw, windEstimated: true, name }, at(15, 225), calm, 0)).toBe(FIT_PLAIN);
    }
    expect(launchFit({ ...sw, name: 'Glacier Point' }, at(15, 225), calm, 0)).toBe(FIT_ON);
  });

  it('flags sourced-sector tailwinds at or above 10 km/h in tailWind, matching launchFit', () => {
    const south = { wind: 2 << 8 };
    expect(tailWind(south, at(10, 0))).toBe(true);
    expect(tailWind(south, at(14, 0))).toBe(true);
    expect(tailWind(south, at(9.9, 0))).toBe(false);
    expect(tailWind(south, at(14, 180))).toBe(false);
    expect(tailWind({ ...south, windEstimated: true }, at(14, 0))).toBe(false);
    expect(tailWind({ wind: 0xaaaa }, at(14, 0))).toBe(false);
    expect(tailWind({}, at(14, 0))).toBe(false);
    expect(tailWind(south, null)).toBe(false);
  });
});
