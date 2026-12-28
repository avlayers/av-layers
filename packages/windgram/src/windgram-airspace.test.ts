import { describe, expect, it } from 'vitest';
import { airspaceLinesMarkup, airspaceRows, pointZonesAt, routeAirspaceMarkup, routeBoxAt, routeBoxRect, routeZonesAt } from './windgram-airspace.ts';
import { flightLevelM } from './airspace-limit.ts';
import { renderWindgramSvg } from './windgram-chart.ts';
import { routeSectionSvg } from './route-section.ts';
import { dayView, fixture, merged } from '~tests/windgram-harness.ts';

const scale = { top: 10, bottom: 210, floorM: 0, topM: 4000 };
const level = (pressureHpa: number, heightM: number) => ({ pressureHpa, heightM }) as never;

describe('pointZonesAt', () => {
  it('labels equipment zones and dashes both boundaries', () => {
    const svg = airspaceLinesMarkup(scale, [
      { tag: 'TMZ G', kind: 'radio', equipment: 'TMZ', cls: 'G', floor: { m: 500, text: '500' }, ceiling: { m: 2000, text: '2000' } }
    ], [[{ x: 0, hour: undefined }, { x: 50, hour: undefined }]]);
    expect(svg).toContain('>TMZ</text>');
    expect(svg.match(/data-ceiling/g)).toHaveLength(2);
  });

  it('breaks only the AGL boundary where terrain is missing', () => {
    const zone = { tag: 'TMZ G', kind: 'radio', equipment: 'TMZ', cls: 'G', floor: { m: 500, agl: true, text: '500 AGL' }, ceiling: { m: 2000, text: '2000' } } as const;
    const hour = { modelTerrainM: 500 } as never;
    const run = [0, 10, 20, 30, 40].map(x => ({ x, hour: x === 20 ? undefined : hour }));
    const svg = airspaceLinesMarkup(scale, [zone], [run]);
    expect(svg).toContain('M0 160L10 160M30 160L40 160');
    expect(svg).toContain('M0 110L10 110L20 110L30 110L40 110');
    expect(svg).toContain('>TMZ</text>');
    expect(pointZonesAt(scale, [zone], undefined)[0]).toMatchObject({ floor: null, ceiling: 2000 });
  });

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

    it('draws equipment over exact spans without shading or blocking a gap', () => {
      const tmz = { ...zone('TMZ G', 'radio', 0, 4000, null, 1000, false), equipment: 'TMZ' as const,
        spans: [[0, 1700], [2000, 4000]] as const };
      const { shade, line } = routeAirspaceMarkup(scale, x, [tmz]);
      expect(shade).toBe('');
      expect(line.match(/class="wg-equipment"/g)).toHaveLength(2);
      expect(line).toContain('width="17"');
      expect(routeBoxAt(scale, [tmz], 3000, 800)).toBeUndefined();
      expect(routeZonesAt(scale, [tmz], 1800, 1900)).toEqual([]);
      const missing = routeAirspaceMarkup(scale, x, [{ ...tmz, terrainMissing: true }]);
      expect(missing.line).toContain('>TMZ</text>');
      expect(missing.line).toContain('M0 160h17');
      expect(missing.line).not.toContain('<rect');
    });

    it('stacks adjacent equipment labels inside the right edge without moving their spans', () => {
      const { line } = routeAirspaceMarkup(scale, x, [
        { ...zone('RMZ G', 'radio', 9300, 9700, null, 2000, false), equipment: 'RMZ' },
        { ...zone('TMZ G', 'radio', 9800, 10000, null, 2000, false), equipment: 'TMZ' }
      ], undefined, 100);
      expect(line).toContain('x="93" y="110" width="4"');
      expect(line).toContain('x="98" y="110" width="2"');
      expect(line).toContain('<text x="71" y="122"');
      expect(line).toContain('<text x="71" y="134"');
    });

    it('hatches each volume and draws individual [floor, ceiling] perimeters without joining unrelated heights', () => {
      const { shade, line } = routeAirspaceMarkup(scale, x, [ctr, tma, zone('R', 'nogo', 20_000, 21_000, null, 1000)]);
      expect(shade.match(/wg-as-shade/g)).toHaveLength(3);
      expect(shade.match(/fill="url\(#route-section-airspace-ctl\)"/g)).toHaveLength(2);
      expect(shade.match(/fill="url\(#route-section-airspace-nogo\)"/g)).toHaveLength(1);
      const custom = routeAirspaceMarkup(scale, x, [ctr, zone('R', 'nogo', 20_000, 21_000, null, 1000)], undefined, Infinity, 'sec-2');
      expect(custom.shade).toContain('fill="url(#sec-2-airspace-ctl)"');
      expect(custom.shade).toContain('fill="url(#sec-2-airspace-nogo)"');
      expect(shade.match(/data-nogo/g)).toHaveLength(1);
      // CTR closes [SFC, 1000 m] with vertical walls and a dashed ceiling; no floor line at surface.
      expect(line).toContain('M0 210V160M50 210V160');
      expect(line).toContain('<path d="M0 160H50" class="wg-as-line" data-ceiling=""/>');
      // TMA closes [1500 m, 3000 m] with its own vertical walls, solid floor and dashed ceiling.
      expect(line).toContain('M50 135V60M90 135V60');
      expect(line).toContain('<path d="M50 135H90" class="wg-as-line" data-floor=""/>');
      expect(line).toContain('<path d="M50 60H90" class="wg-as-line" data-ceiling=""/>');
      // Never joins CTR ceiling (y=160) to TMA floor (y=135) across clear air.
      expect(line).not.toContain('M50 160V135');
      expect(line).toContain('<g class="wg-as" data-nogo="">');
    });

    it('never inverts stacked zones: a surface danger zone under a high CTA leaves clear air between them unenclosed', () => {
      // Matakitaki regression: NZD821 (SFC–1372 m / 4500 ft) from 4.3–11.6 km under CTA C (2896 m / 9500 ft – UNL) across 0–27 km.
      const nzd = zone('NZD821 MILITARY', 'danger', 4300, 11_600, null, 1372);
      const cta = zone('CTA C', 'ctl', 0, 27_000, 2896, null);
      const { shade, line } = routeAirspaceMarkup(scale, x, [cta, nzd]);
      const yNzdTop = 141.4; // 210 - (1372 / 4000) * 200
      const yCtaFloor = 65.2; // 210 - (2896 / 4000) * 200
      expect(shade).toContain('fill="url(#route-section-airspace-caution)" class="wg-as wg-as-shade" data-caution="" data-surface=""');
      expect(shade).toContain('fill="url(#route-section-airspace-ctl)" class="wg-as wg-as-shade"');
      // NZD821 closes [SFC, 4500 ft] (y=210..141.4) with a dashed ceiling.
      expect(line).toContain(`M43 210V${yNzdTop}M116 210V${yNzdTop}`);
      expect(line).toContain(`<path d="M43 ${yNzdTop}H116" class="wg-as-line" data-ceiling=""/>`);
      // CTA C closes [9500 ft, top] (y=65.2..10) with a solid floor across the full route.
      expect(line).toContain(`M0 ${yCtaFloor}V10M270 ${yCtaFloor}V10`);
      expect(line).toContain(`<path d="M0 ${yCtaFloor}H270" class="wg-as-line" data-floor=""/>`);
      // Clear air between 4500 ft (141.4) and 9500 ft (65.2) has no vertical walls joining them.
      expect(line).not.toContain(`M43 ${yCtaFloor}V${yNzdTop}`);
      expect(line).not.toContain(`M116 ${yNzdTop}V${yCtaFloor}`);
    });

    it('closes a shelf ending in open air from floor to top, never down to the ground', () => {
      const { line } = routeAirspaceMarkup(scale, x, [zone('TMA', 'ctl', 0, 9000, 1500, 3000)]);
      expect(line).toContain('M0 135V60M90 135V60');
      expect(line).toContain('<path d="M0 135H90" class="wg-as-line" data-floor=""/>');
      expect(line).toContain('<path d="M0 60H90" class="wg-as-line" data-ceiling=""/>');
      expect(line).not.toMatch(/V210|\b210V/);
    });

    it('paints higher-rank volumes on top where zones overlap', () => {
      const nogoOverCtl = routeAirspaceMarkup(scale, x, [zone('R', 'nogo', 0, 9000, 1000, 2000), zone('TMA', 'ctl', 0, 9000, 1000, 3000)]).line;
      expect(nogoOverCtl.indexOf('<g class="wg-as">')).toBeLessThan(nogoOverCtl.indexOf('<g class="wg-as" data-nogo="">'));
      const ctlOverDanger = routeAirspaceMarkup(scale, x, [zone('TMA', 'ctl', 0, 9000, 1000, 3000), zone('DNG', 'danger', 0, 9000, 1000, 2000)]).line;
      expect(ctlOverDanger.indexOf('<g class="wg-as" data-caution="">')).toBeLessThan(ctlOverDanger.indexOf('<g class="wg-as">'));
    });

    it('renders caution (danger) airspace on Windgram with data-caution and both floor and ceiling dashed', () => {
      const dropzone = { tag: 'PJE SKYDIVE SFC–FL150', kind: 'danger', cls: '', floor: { m: 500, text: '500m' }, ceiling: { m: 3000, text: '3000m' } } as const;
      const svg = airspaceLinesMarkup(scale, [dropzone], [[{ x: 0, hour: undefined }, { x: 100, hour: undefined }]]);
      expect(svg).toContain('<g class="wg-as" data-caution="">');
      expect(svg.match(/data-ceiling=""/g)).toHaveLength(2);
      const { markup } = airspaceRows(pointZonesAt(scale, [dropzone], undefined), 0, 200, 40);
      expect(markup).toContain('class="wg-as-tag" data-caution=""');
    });

    it('treats a floor below the chart floor as the surface, with no floor line', () => {
      const { line, shade } = routeAirspaceMarkup({ ...scale, floorM: 500 }, x, [zone('CTR', 'ctl', 0, 5000, 200, 1000)]);
      expect(shade).toContain('data-surface=""');
      expect(line).toContain('<path d="M0 210V181.43M50 210V181.43" class="wg-as-line"/>');
      expect(line).toContain('<path d="M0 181.43H50" class="wg-as-line" data-ceiling=""/>');
      expect(line).not.toContain('data-floor=""');
    });

    it('clamps the cursor box to the plot', () => {
      expect(routeBoxRect(scale, x, zone('TMA', 'ctl', 0, 9000, 1500, null))).toEqual({ x: 0, y: 10, width: 90, height: 125 });
      expect(routeBoxRect(scale, x, ctr)).toEqual({ x: 0, y: 160, width: 50, height: 50 });
    });

    it('draws nothing for radio or open-topped zones, nor for boxes off the chart', () => {
      const off = [zone('RMZ', 'radio', 0, 9000, null, null, false), zone('HIGH', 'ctl', 0, 9000, 5000, null), zone('LOW', 'ctl', 0, 9000, null, -10)];
      expect(routeAirspaceMarkup(scale, x, off)).toEqual({ shade: '', line: '' });
    });

    it('counts a floor under the lowest ground of a stretch as the ground, and skips zones topped under terrain', () => {
      const { line, shade } = routeAirspaceMarkup(scale, x, [zone('TMA', 'ctl', 0, 9000, 800, 3000)], () => 900);
      expect(line).toContain('<path d="M0 60H90" class="wg-as-line" data-ceiling=""/>');
      expect(line).not.toContain('data-floor=""');
      expect(shade).toContain('data-surface=""');
      // A zone topped under terrain (ceiling 1000 m <= ground 1200 m) is skipped; only the shelf above ground draws.
      const above = routeAirspaceMarkup(scale, x, [zone('R', 'nogo', 0, 9000, null, 1000), zone('TMA', 'ctl', 0, 9000, 1500, 3000)], () => 1200);
      expect(above.shade.match(/wg-as-shade/g)).toHaveLength(1);
      expect(above.shade).not.toContain('data-nogo=""');
      expect(above.line).toContain('<path d="M0 135V60M90 135V60" class="wg-as-line"/>');
      expect(above.line).toContain('<path d="M0 135H90" class="wg-as-line" data-floor=""/>');
      expect(above.line).toContain('<path d="M0 60H90" class="wg-as-line" data-ceiling=""/>');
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

    it('marks airspace that failed to load with its own strip, over the ground, not the no-forecast hatch', () => {
      const input = { width: 360, height: 124, lengthM: 40_000, columns: [], ground: [{ atM: 0, m: 300 }, { atM: 40_000, m: 300 }], turnpoints: [], system: 'metric' as const, southern: false, airspaceUnknown: [[0, 10_000]] as const };
      const svg = routeSectionSvg(input);
      expect(svg).toMatch(/<rect x="[\d.]+" y="[\d.]+" width="[\d.]+" height="8" class="route-section-airspace-unknown" fill="url\(#route-section-airspace-unknown\)"\/>/);
      expect(svg.indexOf('route-section-ground')).toBeLessThan(svg.indexOf('class="route-section-airspace-unknown"'));
      expect(routeSectionSvg({ ...input, airspaceUnknown: [] })).not.toContain('class="route-section-airspace-unknown"');
    });

    it('draws hatched airspace volumes over the climb dome and under terrain across all chart themes', () => {
      const col = (atM: number) => ({
        atM, groundM: 300, covered: true, liftMslM: 2200, thermalTopM: 2400, lclM: 2300, cloudBaseM: null, overdeveloped: false, lowCloud: false,
        noLift: false, night: false, liftAglM: null, climbMps: null, wStarMps: 2.5, windFromDeg: 270, windMps: 6, hazard: null, advisories: [],
        surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null
      });
      for (const theme of ['paper', 'navy', 'window'] as const) {
        const svg = routeSectionSvg({
          width: 360, height: 180, lengthM: 40_000, columns: [col(0), col(20_000), col(40_000)],
          ground: [{ atM: 0, m: 300 }, { atM: 40_000, m: 300 }], turnpoints: [], system: 'metric', southern: false, theme,
          airspace: [ctr, zone('R 99', 'nogo', 10_000, 20_000, null, 1500), zone('RMZ', 'radio', 0, 40_000, null, null, false)],
          airspaceUnknown: [[30_000, 40_000]]
        });
        expect(svg, theme).toContain('id="route-section-airspace-ctl"');
        expect(svg, theme).toContain('id="route-section-airspace-nogo"');
        expect(svg, theme).toContain('id="route-section-airspace-caution"');
        expect(svg.indexOf('wg-climb-'), theme).toBeLessThan(svg.indexOf('wg-as-shade'));
        expect(svg.indexOf('wg-as-shade'), theme).toBeLessThan(svg.indexOf('class="wg-as-line"'));
        expect(svg.indexOf('class="wg-as-line"'), theme).toBeLessThan(svg.indexOf('route-section-ground'));
        expect(svg.indexOf('route-section-ground'), theme).toBeLessThan(svg.indexOf('class="route-section-airspace-unknown"'));
        expect(svg.match(/wg-as-shade/g), theme).toHaveLength(2);
        expect(svg, theme).not.toContain('wg-as-tag');
      }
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
