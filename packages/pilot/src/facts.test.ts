import { describe, expect, it } from 'vitest';
import { daylightInBox } from './daylight-box.ts';
import { isDark } from './facts.ts';
import { latLon, xy, type Box } from './geo.ts';

describe('daylightInBox', () => {
  const alps: Box = [xy(48, 9)[0], xy(48, 9)[1], xy(46, 13)[0], xy(46, 13)[1]];
  it('short-circuits clear daytime and nighttime boxes', () => {
    expect(daylightInBox(alps, Date.UTC(2026, 7, 13, 11))).toBe('lit');
    expect(daylightInBox(alps, Date.UTC(2026, 7, 13, 22))).toBe('dark');
  });
  it('returns mixed when the box straddles or approaches civil twilight', () => {
    expect(daylightInBox(alps, Date.UTC(2026, 7, 13, 19, 0))).toBe('mixed');
    expect(daylightInBox(alps, NaN)).toBe('mixed');
  });
  it('returns mixed on high-latitude solar-midnight convexity when all four corners and middle are lit', () => {
    /* Southern Norway at summer solstice solar midnight for 8°E: corners + middle are lit, southern midpoint is dark. */
    const at = Date.UTC(2026, 5, 20, 23, 30);
    const [x0, y0] = xy(61.35, 2);
    const [x1, y1] = xy(60.55, 14);
    const box: Box = [x0, y0, x1, y1];
    const cornersAndMiddle = [
      [x0, y0],
      [x1, y0],
      [x0, y1],
      [x1, y1],
      [(x0 + x1) / 2, (y0 + y1) / 2]
    ] as const;
    expect(cornersAndMiddle.map(pt => isDark(latLon(pt), at))).toEqual([false, false, false, false, false]);
    expect(isDark({ lat: 60.55, lon: 8 }, at)).toBe(true);
    expect(daylightInBox(box, at)).toBe('mixed');
  });
});
