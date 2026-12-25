import { describe, expect, it } from 'vitest';
import { KREUZJOCH, NEDER, TELFES } from '../test/zones.ts';
import { distance, latLon } from './geo.ts';
import { decodeLine, encodeLine, encodePoints, LONGEST_M, MOST_POINTS } from './polyline.ts';
import { TASK_FORMATS, taskFile, waypoints, xctrackCode, xctrackLink } from './tasks.ts';

const LINE = [KREUZJOCH, NEDER, TELFES] as const;
describe('routes as text and files', () => {
  const places = LINE.map(latLon);
  it('come back from a link', () => {
    const back = decodeLine(encodePoints(LINE))!;
    expect(back).toHaveLength(3);
    back.forEach((at, i) => expect(distance(at, LINE[i]!)).toBeLessThan(2));
    expect(encodeLine(places)).toBe(encodePoints(LINE));
  });
  it('refuse what is no route', () => {
    for (const text of ['', '%', 'zzzzzzzz~~~~', '_p~iF']) expect(decodeLine(text), text).toBeNull();
    expect(MOST_POINTS).toBe(30);
    expect(LONGEST_M).toBe(500_000);
  });
  it('go into every instrument', () => {
    const points = waypoints(places.map((place, i) => ({ ...place, alt: 1500 + i * 100 })));
    for (const format of TASK_FORMATS) {
      const { name, text } = taskFile(format, points);
      expect(name).toBe(`route.${format}`);
      expect(text, format).toMatch(/47\.14510|47\.1451|4708\.706N/);
    }
    expect(JSON.parse(taskFile('xctsk', points).text)).toMatchObject({ taskType: 'CLASSIC', version: 1 });
    expect(xctrackCode(points)).toMatch(/^XCTSK:/);
    expect(xctrackLink(places)).toContain('xctrack.org/xcplanner?route=47.14510');
  });
});
