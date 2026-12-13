import { describe, expect, it } from 'vitest';
import { flightLevelM, limitHeightM, placeTags, routeAirspaceMarkup } from './windgram-airspace.ts';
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

describe('placeTags', () => {
  it('puts each tag on its floor, a ground-up zone on its ceiling, and only the lowest floor above the chart on the top edge', () => {
    const tags = placeTags(scale, [
      { tag: 'CTR', nogo: false, floor: null, ceiling: 1000 },
      { tag: 'TMA', nogo: false, floor: 2000, ceiling: 5000 },
      { tag: 'HIGH', nogo: false, floor: 6000, ceiling: 7000 },
      { tag: 'HIGHER', nogo: false, floor: 6500, ceiling: 7000 },
      { tag: 'UNDER', nogo: false, floor: null, ceiling: -10 },
      { tag: 'OVER', nogo: true, floor: null, ceiling: 9000 }
    ]);
    expect(tags).toEqual([
      { text: '▲ HIGH', nogo: false, y: 34 },
      { text: 'OVER', nogo: true, y: 46 },
      { text: 'TMA', nogo: false, y: 108 },
      { text: 'CTR', nogo: false, y: 158 }
    ]);
  });

  it('nudges close tags apart and lifts a stack that runs off the bottom, never past the top', () => {
    const near = placeTags(scale, [{ tag: 'A', nogo: false, floor: 2000, ceiling: null }, { tag: 'B', nogo: true, floor: 2050, ceiling: null }]);
    expect(near.map(tag => Math.round(tag.y * 10) / 10)).toEqual([105.5, 117.5]);
    const low = placeTags(scale, [1, 2, 3].map(i => ({ tag: `${i}`, nogo: false, floor: i, ceiling: null })));
    expect(low.map(tag => tag.y)).toEqual([184, 196, 208]);
    const many = placeTags(scale, [
      { tag: 'UP', nogo: false, floor: 9000, ceiling: null },
      ...Array.from({ length: 20 }, (_, i) => ({ tag: `${i}`, nogo: false, floor: 100 + i * 10, ceiling: null }))
    ]);
    expect(many.map(tag => tag.text)).toEqual(Array.from({ length: 15 }, (_, i) => `${14 - i}`));
    expect([many[0]!.y, many.at(-1)!.y]).toEqual([40, 208]);
    // A ▲ pinned at the top and a stack under the pilot: the low tags still fit above the bottom.
    const pinned = placeTags(scale, [
      { tag: 'UP', nogo: false, floor: 9000, ceiling: null }, { tag: 'R', nogo: true, floor: null, ceiling: 160 },
      { tag: 'TMA', nogo: false, floor: 150, ceiling: 3000 }, { tag: 'CTR', nogo: false, floor: null, ceiling: 120 }
    ]);
    expect(pinned.map(tag => [tag.text, tag.y])).toEqual([['▲ UP', 34], ['R', 184], ['TMA', 196], ['CTR', 208]]);
    // A floor under the chart: tagged on the ceiling.
    expect(placeTags(scale, [{ tag: 'TMA', nogo: false, floor: -500, ceiling: 2000 }])).toEqual([{ text: 'TMA', nogo: false, y: 108 }]);
  });
});

describe('charts', () => {
  it('draws floor and dashed ceiling lines and the tags on the Windgram, nothing without airspace', () => {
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
    expect(svg).toContain('>CTR ANNECY D SFC–4000ft</text>');
    expect(svg).toMatch(/<g class="wg-as-tag" data-nogo="">/);
  });

  it('tints each route stretch, moves only overlapping tags, keeps tags in the plot, tags each airspace once and one floor above it per stretch', () => {
    const x = (atM: number) => atM / 100;
    const { lines, tags } = routeAirspaceMarkup(scale, x, 210, [
      { tag: 'CTR', nogo: false, fromM: 0, toM: 5000, floorM: null, ceilingM: 1000 },
      { tag: 'TMA', nogo: false, fromM: 1000, toM: 9000, floorM: null, ceilingM: 1100 },
      { tag: 'RESTRICTED', nogo: true, fromM: 20_000, toM: 21_000, floorM: null, ceilingM: 1000 },
      { tag: 'LOW', nogo: false, fromM: 10_000, toM: 15_000, floorM: 5000, ceilingM: null },
      { tag: 'HIGH', nogo: false, fromM: 12_000, toM: 18_000, floorM: 6000, ceilingM: null },
      { tag: 'CTR', nogo: false, fromM: 19_000, toM: 20_000, floorM: null, ceilingM: 1000 }
    ]);
    expect(lines.match(/wg-as-tint/g)).toHaveLength(6);
    expect([...tags.matchAll(/<text x="([^"]+)" y="([^"]+)"[^>]*>([^<]+)/g)].map(match => [match[3], Number(match[1]), Number(match[2])])).toEqual([
      ['CTR', 3, 158], ['RESTRICTED', 143, 158], ['TMA', 13, 170], ['▲ LOW', 103, 34]
    ]);
    // Low tags crossing at the floor stack upward; a high airspace skipped under a lower one is tagged where it is lowest.
    const low = routeAirspaceMarkup(scale, x, 210, [
      { tag: 'A', nogo: false, fromM: 0, toM: 3000, floorM: 10, ceilingM: null },
      { tag: 'B', nogo: false, fromM: 0, toM: 3000, floorM: 5, ceilingM: null },
      { tag: 'LOW', nogo: false, fromM: 5000, toM: 8000, floorM: 5000, ceilingM: null },
      { tag: 'HIGH', nogo: false, fromM: 5000, toM: 8000, floorM: 6000, ceilingM: null },
      { tag: 'HIGH', nogo: false, fromM: 12_000, toM: 14_000, floorM: 6000, ceilingM: null }
    ]).tags;
    expect([...low.matchAll(/<text x="([^"]+)" y="([^"]+)"[^>]*>([^<]+)/g)].map(match => [match[3], Number(match[1]), Number(match[2])]).sort()).toEqual([
      ['A', 3, 207.5], ['B', 3, 195.5], ['▲ HIGH', 123, 34], ['▲ LOW', 53, 34]
    ]);
    const svg = routeSectionSvg({ width: 360, height: 124, lengthM: 40_000, columns: [], ground: [], turnpoints: [], system: 'metric', southern: false, airspace: [{ tag: 'CTR', nogo: false, fromM: 0, toM: 5000, floorM: null, ceilingM: 1000 }] });
    expect(svg).toContain('wg-as-tint');
  });
});
