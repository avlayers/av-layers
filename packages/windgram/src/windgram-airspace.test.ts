import { describe, expect, it } from 'vitest';
import { airspaceRows, pointZonesAt, routeAirspaceMarkup, routeBoxAt, routeBoxRect, routeZonesAt } from './windgram-airspace.ts';
import { flightLevelM } from './airspace-limit.ts';
import { renderWindgramSvg } from './windgram-chart.ts';
import { routeSectionSvg } from './route-section.ts';
import { fixture } from './windgram-test-fixture.ts';
import { dayView, merged } from '../../../tests/windgram-harness.ts';

const scale = { top: 10, bottom: 210, floorM: 0, topM: 4000 };
const level = (pressureHpa: number, heightM: number) => ({ pressureHpa, heightM }) as never;

describe('pointZonesAt', () => {
  it('names the zones over the point in readout order, flight levels on the hour, only the lowest floor above the chart', () => {
    const hour = { levels: [level(1000, 100), level(850, 1500), level(700, 3100)], modelTerrainM: 400, fineTerrainM: null } as never;
    const zones = pointZonesAt(scale, [
      { tag: 'TMA', kind: 'ctl', cls: 'D', floor: { m: 1900, fl: 65, text: '' }, ceiling: null },
      { tag: 'CTR', kind: 'ctl', cls: 'D', floor: null, ceiling: { m: 1000, text: '' } },
      { tag: 'HIGH', kind: 'ctl', cls: 'D', floor: { m: 6000, text: '' }, ceiling: null },
      { tag: 'HIGHER', kind: 'ctl', cls: 'D', floor: { m: 6500, text: '' }, ceiling: null },
      { tag: 'UNDER', kind: 'ctl', cls: 'D', floor: null, ceiling: { m: -10, text: '' } },
      { tag: 'R', kind: 'nogo', cls: '', floor: { m: 300, agl: true, text: '' }, ceiling: { m: 2000, agl: true, text: '' } }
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
      airspace: [{ tag: 'CTR ANNECY D SFC–4000ft', kind: 'ctl', cls: 'D', floor: null, ceiling: { m: 4000, text: '' } }, { tag: 'R 99 500ft AGL', kind: 'nogo', cls: '', floor: { m: 152, agl: true, text: '' }, ceiling: { m: 2000, agl: true, text: '' } }]
    }));
    expect(svg.match(/class="wg-as-line"\//g)).toHaveLength(1);
    expect(svg.match(/class="wg-as-line" data-ceiling=""/g)).toHaveLength(2);
    expect(svg).not.toContain('CTR ANNECY');
    expect(svg).toContain('<g data-cursor-airspace=""></g>');
  });

  describe('route boxes', () => {
    const x = (atM: number) => atM / 100;
    const zone = (tag: string, kind: 'ctl' | 'nogo' | 'danger' | 'radio', fromM: number, toM: number, floorM: number | null, ceilingM: number | null, boxed = true) =>
      ({ tag, kind, boxed, fromM, toM, floorM, ceilingM });
    const ctr = zone('CTR', 'ctl', 0, 5000, null, 1000), tma = zone('TMA', 'ctl', 5000.3, 9000, 1500, 3000);

    it('shades each box and steps one limit line: a surface zone\'s top dashed, then the floor above, a free end closing its box', () => {
      const { shade, line } = routeAirspaceMarkup(scale, x, [ctr, tma, zone('R', 'nogo', 20_000, 21_000, null, 1000)]);
      expect(shade.match(/wg-as-shade/g)).toHaveLength(3);
      expect(shade.match(/data-nogo/g)).toHaveLength(1);
      // Into the CTR from the ground, along its top, up the step (float-error boundary joined) to the TMA floor, closed at its end.
      expect(line).toContain('M0 210V160');
      expect(line).toContain('<path d="M0 160H50" class="wg-as-line" data-ceiling=""/>');
      expect(line).toContain('M50 160V135');
      expect(line).toContain('<path d="M50 135H90" class="wg-as-line"/>');
      expect(line).toContain('M90 135V60');
      expect(line).toContain('<g class="wg-as" data-nogo="">');
    });

    it('closes a shelf ending in open air from floor to top, never down to the ground', () => {
      const { line } = routeAirspaceMarkup(scale, x, [zone('TMA', 'ctl', 0, 9000, 1500, 3000)]);
      expect(line).toContain('M0 135V60');
      expect(line).toContain('M90 135V60');
      expect(line).not.toMatch(/V210|\b210V/);
    });

    it('draws a shared shelf floor (within a metre) in the higher rank\'s hue', () => {
      expect(routeAirspaceMarkup(scale, x, [zone('TMA', 'ctl', 0, 9000, 1000, 3000), zone('R', 'nogo', 0, 9000, 1000.5, 2000)]).line).toContain('<g class="wg-as" data-nogo="">');
      expect(routeAirspaceMarkup(scale, x, [zone('DNG', 'danger', 0, 9000, 999.6, 2000), zone('TMA', 'ctl', 0, 9000, 1000, 3000)]).line).toMatch(/^<g class="wg-as">/);
    });

    it('treats a floor below the chart floor as the surface, its top as the line', () => {
      const { line } = routeAirspaceMarkup({ ...scale, floorM: 500 }, x, [zone('CTR', 'ctl', 0, 5000, 200, 1000)]);
      expect(line).toContain('<path d="M0 210V181.43M50 210V181.43" class="wg-as-line"/><path d="M0 181.43H50" class="wg-as-line" data-ceiling=""/>');
    });

    it('clamps the cursor box to the plot', () => {
      expect(routeBoxRect(scale, x, zone('TMA', 'ctl', 0, 9000, 1500, null))).toEqual({ x: 0, y: 10, width: 90, height: 125 });
      expect(routeBoxRect(scale, x, ctr)).toEqual({ x: 0, y: 160, width: 50, height: 50 });
    });

    it('draws nothing for radio or open-topped zones, nor for boxes off the chart', () => {
      const off = [zone('RMZ', 'radio', 0, 9000, null, null, false), zone('HIGH', 'ctl', 0, 9000, 5000, null), zone('LOW', 'ctl', 0, 9000, null, -10)];
      expect(routeAirspaceMarkup(scale, x, off)).toEqual({ shade: '', line: '' });
    });

    it('ranks a controlled zone over a danger area sharing the surface, and dashes the top of all it reaches into', () => {
      expect(routeAirspaceMarkup(scale, x, [zone('DNG', 'danger', 0, 5000, null, 800), ctr]).line)
        .toContain('<g class="wg-as"><path d="M0 210V160M50 210V160" class="wg-as-line"/><path d="M0 160H50" class="wg-as-line" data-ceiling=""/></g>');
      // The danger area reaches higher: its top is the limit, in the no-go hue.
      expect(routeAirspaceMarkup(scale, x, [zone('DNG', 'danger', 0, 5000, null, 3000), ctr]).line)
        .toContain('<g class="wg-as" data-nogo=""><path d="M0 210V60M50 210V60" class="wg-as-line"/><path d="M0 60H50" class="wg-as-line" data-ceiling=""/></g>');
      // A no-go shelf on a CTR's top: no-go to its top; a stack reaching off the chart draws no top.
      expect(routeAirspaceMarkup(scale, x, [ctr, zone('R', 'nogo', 0, 5000, 1000.4, 2000)]).line).toContain('<g class="wg-as" data-nogo=""><path d="M0 210V110M50 210V110"');
      expect(routeAirspaceMarkup(scale, x, [ctr, zone('R', 'nogo', 0, 5000, 500, 1000)]).line).toContain('<g class="wg-as" data-nogo=""><path d="M0 210V160');
      expect(routeAirspaceMarkup(scale, x, [ctr, zone('TMA', 'ctl', 0, 5000, 1000, null)]).line).toBe('<g class="wg-as"><path d="M0 210V10M50 210V10" class="wg-as-line"/></g>');
      // A shelf from 800 m over the whole route, a CTR to 1,000 m under part of it: in from the ground to the shelf's top there.
      const { line, shade } = routeAirspaceMarkup(scale, x, [zone('TMA', 'ctl', 0, 9000, 800, 3000), zone('CTR', 'ctl', 3000, 6000, null, 1000)]);
      expect(line).toContain('<path d="M30 60H60" class="wg-as-line" data-ceiling=""/>');
      expect(line).toContain('<path d="M0 170H30" class="wg-as-line"/>');
      expect(shade.match(/data-surface/g)).toHaveLength(1);
    });

    it('counts a floor under the lowest ground of a stretch as the ground', () => {
      const { line, shade } = routeAirspaceMarkup(scale, x, [zone('TMA', 'ctl', 0, 9000, 800, 3000)], () => 900);
      expect(line).toContain('<path d="M0 60H90" class="wg-as-line" data-ceiling=""/>');
      expect(shade).toContain('data-surface');
      // A CTR topped under the terrain hands the line to the shelf you are in from launch.
      expect(routeAirspaceMarkup(scale, x, [zone('CTR', 'ctl', 0, 9000, null, 1000), zone('TMA', 'ctl', 0, 9000, 1100, 3000)], () => 1200).line)
        .toContain('<path d="M0 60H90" class="wg-as-line" data-ceiling=""/>');
      expect(routeAirspaceMarkup(scale, x, [zone('R', 'nogo', 0, 9000, null, 1000), zone('TMA', 'ctl', 0, 9000, 1500, 3000)], () => 1200).line)
        .toContain('<g class="wg-as"><path d="M0 135V60M90 135V60" class="wg-as-line"/><path d="M0 135H90" class="wg-as-line"/></g>');
    });

    it('finds the box under the cursor: no-go first, then the lowest floor; none below every floor', () => {
      const r = zone('R', 'nogo', 0, 5000, 500, 2000);
      expect(routeBoxAt(scale, [ctr, r], 2000, 800)?.tag).toBe('R');
      expect(routeBoxAt(scale, [ctr, tma], 2000, 800)?.tag).toBe('CTR');
      expect(routeBoxAt(scale, [tma], 7000, 1200)).toBeUndefined();
      expect(routeBoxAt(scale, [zone('RMZ', 'radio', 0, 9000, null, null, false)], 2000, 800)).toBeUndefined();
    });

    it('finds no box in a gap the drawing joins over, only on the stretches read inside it', () => {
      const weave = { ...zone('R', 'nogo', 0, 5000, null, 2000), spans: [[0, 2000], [2400, 5000]] as const };
      expect(routeBoxAt(scale, [weave], 2200, 800)).toBeUndefined();
      expect(routeBoxAt(scale, [weave], 2500, 800)?.tag).toBe('R');
    });

    it('marks airspace that failed to load with its own strip, not the no-forecast hatch, and a ? under the cursor', () => {
      const input = { width: 360, height: 124, lengthM: 40_000, columns: [], ground: [{ atM: 0, m: 300 }, { atM: 40_000, m: 300 }], turnpoints: [], system: 'metric' as const, southern: false, airspaceUnknown: [[0, 10_000]] as const };
      const svg = routeSectionSvg(input);
      expect(svg).toMatch(/<rect x="[\d.]+" y="[\d.]+" width="[\d.]+" height="6" class="wg-as route-section-airspace-unknown" fill="url\(#route-section-airspace-unknown\)"\/>/);
      expect(svg.indexOf('route-section-ground')).toBeLessThan(svg.indexOf('class="wg-as route-section-airspace-unknown"'));
      expect(routeSectionSvg({ ...input, airspaceUnknown: [] })).not.toContain('class="wg-as route-section-airspace-unknown"');
    });

    it('draws boxes under the forecast and the line under the ground', () => {
      const svg = routeSectionSvg({ width: 360, height: 124, lengthM: 40_000, columns: [], ground: [{ atM: 0, m: 300 }, { atM: 40_000, m: 300 }], turnpoints: [], system: 'metric', southern: false, airspace: [ctr] });
      expect(svg.indexOf('wg-as-shade')).toBeLessThan(svg.indexOf('class="wg-as-line"'));
      expect(svg.indexOf('class="wg-as-line"')).toBeLessThan(svg.indexOf('route-section-ground'));
      expect(svg).not.toContain('wg-as-tag');
    });
  });

  it('lists the airspace over a span as callout rows: no-go first, one row each, the lowest above as ▲, the rest counted', () => {
    const zones = [
      { tag: 'TMA', kind: 'ctl' as const, boxed: true, fromM: 0, toM: 9000, floorM: 1500, ceilingM: 3000 },
      { tag: 'TMA', kind: 'ctl' as const, boxed: true, fromM: 9000, toM: 12_000, floorM: 1400, ceilingM: 3000 },
      { tag: 'CTR', kind: 'ctl' as const, boxed: true, fromM: 0, toM: 5000, floorM: null, ceilingM: 1000 },
      { tag: 'R 99', kind: 'nogo' as const, boxed: true, fromM: 4000, toM: 4200, floorM: null, ceilingM: 1000 },
      { tag: 'HIGH', kind: 'ctl' as const, boxed: true, fromM: 0, toM: 9000, floorM: 6000, ceilingM: null },
      { tag: 'HIGHER', kind: 'ctl' as const, boxed: true, fromM: 0, toM: 9000, floorM: 7000, ceilingM: null },
      { tag: 'FAR', kind: 'nogo' as const, boxed: true, fromM: 20_000, toM: 21_000, floorM: null, ceilingM: 1000 }
    ];
    const texts = (markup: string) => [...markup.matchAll(/<text[^>]*>([^<]+)/g)].map(match => match[1]);
    const over = routeZonesAt(scale, zones, 3000, 10_000);
    expect(over.map(zone => zone.tag)).toEqual(['R 99', 'CTR', 'TMA', 'HIGH']);
    const all = airspaceRows(over, 70, 204, 200);
    expect(texts(all.markup)).toEqual(['R 99', 'CTR', 'TMA', '▲ HIGH']);
    expect(all.height).toBe(4 * 14 + 2);
    // The box under the cursor leads with a heavier chip; the list keeps its own height.
    const hot = airspaceRows(over, 70, 204, 200, 'TMA');
    expect(texts(hot.markup)).toEqual(['TMA', 'R 99', 'CTR', '▲ HIGH']);
    expect(hot.markup.match(/data-hot/g)).toHaveLength(1);
    expect(hot.height).toBe(all.height);
    // A hot name that wraps further still fits the list's own lines.
    const narrow = airspaceRows(over, 70, 60, 200), narrowHot = airspaceRows(over, 70, 60, 200, 'HIGH');
    expect(narrowHot.height).toBe(narrow.height);
    expect(texts(narrowHot.markup)[0]).toBe('▲ HIGH');
    expect(texts(airspaceRows(over, 70, 204, 20).markup)).toEqual(['R 99 +3']);
    expect(texts(airspaceRows(over, 70, 204, 20, 'TMA').markup)).toEqual(['TMA +3']);
    // A no-go zone above the chart gives way to the airspace the pilot is in.
    const aboveNogo = routeZonesAt(scale, [{ tag: 'R HIGH', kind: 'nogo' as const, boxed: true, fromM: 0, toM: 9000, floorM: 6000, ceilingM: null }, zones[2]!], 0, 1000);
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
