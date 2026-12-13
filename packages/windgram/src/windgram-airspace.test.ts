import { describe, expect, it } from 'vitest';
import { airspaceRows, flightLevelM, limitHeightM, pointZonesAt, routeAirspaceMarkup, routeZonesAt } from './windgram-airspace.ts';
import { renderWindgramSvg } from './windgram-chart.ts';
import { routeSectionSvg } from './route-section.ts';
import { fixture } from './windgram-test-fixture.ts';
import { dayView, merged } from '../../../tests/windgram-harness.ts';

const scale = { top: 10, bottom: 210, floorM: 0, topM: 4000 };
const level = (pressureHpa: number, heightM: number) => ({ pressureHpa, heightM }) as never;

describe('flight levels', () => {
  it('finds a flight level on the hour’s pressure profile, in ln p', () => {
    const levels = [level(850, 1500), level(700, 3100), level(1000, 100), level(500, 5700)];
    // FL100 is 696.8 hPa: just above the 700 hPa level.
    expect(flightLevelM(levels, 100)).toBeCloseTo(3100 + 2600 * Math.log(700 / 696.8) / Math.log(700 / 500), 0);
    expect(flightLevelM(levels, 50)).toBeCloseTo(1500 + 1600 * Math.log(850 / 843.1) / Math.log(850 / 700), 0);
    expect(flightLevelM(levels.slice(0, 2), 200)).toBeNull();
  });

  it('falls back to the conservative height without a profile, and stands AGL limits on the ground', () => {
    const hour = { levels: [], modelTerrainM: 400, fineTerrainM: 650 } as never;
    expect(limitHeightM({ m: 1400, fl: 65 }, hour)).toBe(1400);
    expect(limitHeightM({ m: 300, agl: true }, hour)).toBe(950);
    expect(limitHeightM({ m: 300, agl: true }, { ...(hour as object), fineTerrainM: null } as never)).toBe(700);
    expect(limitHeightM({ m: 1219 }, hour)).toBe(1219);
  });
});

describe('pointZonesAt', () => {
  it('names the zones over the point in readout order, flight levels on the hour, only the lowest floor above the chart', () => {
    const hour = { levels: [level(1000, 100), level(850, 1500), level(700, 3100)], modelTerrainM: 400, fineTerrainM: null } as never;
    const zones = pointZonesAt(scale, [
      { tag: 'TMA', nogo: false, floor: { m: 1900, fl: 65 }, ceiling: null },
      { tag: 'CTR', nogo: false, floor: null, ceiling: { m: 1000 } },
      { tag: 'HIGH', nogo: false, floor: { m: 6000 }, ceiling: null },
      { tag: 'HIGHER', nogo: false, floor: { m: 6500 }, ceiling: null },
      { tag: 'UNDER', nogo: false, floor: null, ceiling: { m: -10 } },
      { tag: 'R', nogo: true, floor: { m: 300, agl: true }, ceiling: { m: 2000, agl: true } }
    ], hour);
    expect(zones.map(zone => [zone.tag, Math.round(zone.floor ?? -1), zone.above])).toEqual([
      ['R', 700, false], ['CTR', -1, false], ['TMA', Math.round(flightLevelM((hour as { levels: never[] }).levels, 65)!), false], ['HIGH', 6000, true]
    ]);
  });
});

describe('charts', () => {
  it('draws floor and dashed ceiling lines on the Windgram, names nothing at rest, nothing without airspace', () => {
    const fix = fixture([12, 13, 14]);
    const plain = renderWindgramSvg(dayView(fix.forecast(merged(fix)), { heightRange: 'soaring', widthPx: 620 }));
    expect(renderWindgramSvg(dayView(fix.forecast(merged(fix)), { heightRange: 'soaring', widthPx: 620, airspace: [] }))).toBe(plain);
    expect(plain).not.toContain('wg-as');
    const svg = renderWindgramSvg(dayView(fix.forecast(merged(fix)), {
      heightRange: 'soaring', widthPx: 620,
      airspace: [{ tag: 'CTR ANNECY D SFC–4000ft', nogo: false, floor: null, ceiling: { m: 4000 } }, { tag: 'R 99 500ft AGL', nogo: true, floor: { m: 152, agl: true }, ceiling: { m: 2000, agl: true } }]
    }));
    expect(svg.match(/class="wg-as-line"\//g)).toHaveLength(1);
    expect(svg.match(/class="wg-as-line" data-ceiling=""/g)).toHaveLength(2);
    expect(svg).not.toContain('CTR ANNECY');
    expect(svg).toContain('<g data-cursor-airspace=""></g>');
  });

  it('tints each route stretch, stronger for no-go, with no tags at rest', () => {
    const zones = [
      { tag: 'CTR', nogo: false, fromM: 0, toM: 5000, floorM: null, ceilingM: 1000 },
      { tag: 'R', nogo: true, fromM: 20_000, toM: 21_000, floorM: null, ceilingM: 1000 }
    ];
    const lines = routeAirspaceMarkup(scale, (atM: number) => atM / 100, zones);
    expect(lines.match(/wg-as-tint/g)).toHaveLength(2);
    expect(lines).toContain('<g class="wg-as" data-nogo="">');
    const svg = routeSectionSvg({ width: 360, height: 124, lengthM: 40_000, columns: [], ground: [], turnpoints: [], system: 'metric', southern: false, airspace: zones });
    expect(svg).toContain('wg-as-tint');
    expect(svg).not.toContain('wg-as-tag');
  });

  it('lists the airspace over a span as callout rows: no-go first, one row each, the lowest above as ▲, the rest counted', () => {
    const zones = [
      { tag: 'TMA', nogo: false, fromM: 0, toM: 9000, floorM: 1500, ceilingM: 3000 },
      { tag: 'TMA', nogo: false, fromM: 9000, toM: 12_000, floorM: 1400, ceilingM: 3000 },
      { tag: 'CTR', nogo: false, fromM: 0, toM: 5000, floorM: null, ceilingM: 1000 },
      { tag: 'R 99', nogo: true, fromM: 4000, toM: 4200, floorM: null, ceilingM: 1000 },
      { tag: 'HIGH', nogo: false, fromM: 0, toM: 9000, floorM: 6000, ceilingM: null },
      { tag: 'HIGHER', nogo: false, fromM: 0, toM: 9000, floorM: 7000, ceilingM: null },
      { tag: 'FAR', nogo: true, fromM: 20_000, toM: 21_000, floorM: null, ceilingM: 1000 }
    ];
    const texts = (markup: string) => [...markup.matchAll(/<text[^>]*>([^<]+)/g)].map(match => match[1]);
    const over = routeZonesAt(scale, zones, 3000, 10_000);
    expect(over.map(zone => zone.tag)).toEqual(['R 99', 'CTR', 'TMA', 'HIGH']);
    const all = airspaceRows(over, 70, 204, 200);
    expect(texts(all.markup)).toEqual(['R 99', 'CTR', 'TMA', '▲ HIGH']);
    expect(all.height).toBe(4 * 14 + 2);
    expect(texts(airspaceRows(over, 70, 204, 20).markup)).toEqual(['R 99 +3']);
    // A no-go zone above the chart gives way to the airspace the pilot is in.
    const aboveNogo = routeZonesAt(scale, [{ tag: 'R HIGH', nogo: true, fromM: 0, toM: 9000, floorM: 6000, ceilingM: null }, zones[2]!], 0, 1000);
    expect(texts(airspaceRows(aboveNogo, 0, 204, 20).markup)).toEqual(['CTR +1']);
    // A long name wraps at spaces over as many lines as fit; the last line shown is cut only when it runs out of room.
    const long = routeZonesAt(scale, [{ ...zones[0]!, tag: 'CTR NZA756, QUEENSTOWN, C D SFC–7500ft' }, zones[2]!], 0, 1000);
    const wrapped = airspaceRows(long, 0, 140, 200);
    expect(texts(wrapped.markup)).toEqual(['CTR', 'CTR NZA756,', 'QUEENSTOWN, C D', 'SFC–7500ft']);
    expect(wrapped.height).toBe(4 * 14 + 2);
    expect(wrapped.markup.match(/<rect/g)).toHaveLength(2);
    expect(texts(airspaceRows(long, 0, 140, 30).markup)).toEqual(['CTR +1']);
    // No width yet: still a few characters a line, never a hang.
    expect(texts(airspaceRows(long, 0, 0, 30).markup)).toEqual(['CTR', '+1']);
    expect(texts(airspaceRows(long.slice(1), 0, 140, 30).markup)).toEqual(['CTR NZA756,', 'QUEENSTOWN, C D…']);
    expect(airspaceRows(routeZonesAt(scale, zones, 30_000, 31_000), 70, 204, 50)).toEqual({ markup: '', height: 0 });
  });
});
