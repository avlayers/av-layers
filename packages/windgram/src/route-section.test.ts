import { describe, expect, it } from 'vitest';
import { routeSectionSvg, type RouteSectionColumn, type RouteSectionInput } from './route-section.ts';

const column = (atM: number, over: Partial<RouteSectionColumn> = {}): RouteSectionColumn => ({
  atM, groundM: 600, covered: true, liftMslM: 2200, thermalTopM: 2400, lclM: 2300, cloudBaseM: null, overdeveloped: false,
  noLift: false, liftAglM: null, climbMps: null, wStarMps: 2.5, windFromDeg: 270, windMps: 6, hazard: null,
  surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null, ...over
});
const input = (columns: RouteSectionColumn[], over: Partial<RouteSectionInput> = {}): RouteSectionInput => ({
  width: 360, height: 124, lengthM: 40_000, columns, ground: columns.map(item => ({ atM: item.atM, m: item.groundM })),
  turnpoints: [{ atM: 0, time: '12:00' }, { atM: 20_000, time: '13:00' }, { atM: 40_000, time: '14:00' }], system: 'metric', southern: false, ...over
});

describe('routeSectionSvg', () => {
  it('draws wind rows by height in place of the boundary-layer barbs, and the night after sunset', () => {
    const winds = [0, 20_000, 40_000].flatMap(atM => [1000, 1800, 2600].map(heightM => ({ atM, heightM, fromDeg: 270, mps: 8 })));
    const svg = routeSectionSvg(input([column(0), column(20_000), column(40_000)], { height: 220, winds, sunsetAtM: 30_000 }));
    expect(svg.match(/wg-barb-native/g)).toHaveLength(9);
    expect(svg).not.toContain('Boundary-layer mean wind');
    expect(svg).toContain('route-section-sunset');
    expect(routeSectionSvg(input([column(0, { covered: false, pending: true })]))).toContain('route-section-pending');
  });

  it('draws the Windgram dome, top of lift, barbs and the turnpoint marks', () => {
    const svg = routeSectionSvg(input([column(0), column(20_000), column(40_000)]));
    expect(svg).toContain('wg-climb-');
    expect(svg).toContain('wg-tol-core');
    expect(svg).toContain('wg-barb');
    expect(svg).toContain('route-section-tp-label');
    expect(svg.match(/route-section-end/g)).toHaveLength(2);
    expect(svg).toContain('40 km of route');
  });

  it('breaks the top of lift where a column has none, and veils a hazard', () => {
    const svg = routeSectionSvg(input([column(0), column(10_000), column(20_000, { liftMslM: null, wStarMps: null, hazard: 'storm' }), column(30_000), column(40_000)]));
    expect(svg.match(/class="wg-tol-core"/g)).toHaveLength(1);
    expect((svg.match(/d="M[^"]*"\s+class="wg-tol-core"/)?.[0].match(/M/g) ?? []).length).toBe(2);
    expect(svg).toContain('route-section-veil');
  });

  it('hatches missing data and draws an empty route without failing', () => {
    expect(routeSectionSvg(input([column(0, { covered: false }), column(40_000)]))).toContain('url(#route-section-missing)');
    expect(routeSectionSvg(input([], { lengthM: 0, turnpoints: [] }))).toContain('<svg');
  });

  it('draws sky cover, rain from the cloud, the crux, and the Windgram rows and cursor', () => {
    const svg = routeSectionSvg(input([column(0), column(10_000, { cloudCoverPercent: 95, lowCloudPercent: 80, precipMmHr: 1.2, cloudBaseM: 1800 }), column(20_000, { liftMslM: 1100 }), column(30_000), column(40_000)],
      { height: 220 }));
    expect(svg).toContain('data-sky-cover="ovc"');
    expect(svg).toContain('route-section-rain');
    expect(svg).toContain('route-section-crux');
    expect(svg).toContain('Lift w*');
    expect(svg).toContain('data-wg-theme="paper"');
    expect(svg).toContain('wg-lift-chip');
    expect(svg).toContain('data-cursor-readout');
    expect(svg).not.toContain('<title>Hazard');
  });

  it('keeps navy axes free of lift chips', () => {
    const svg = routeSectionSvg(input([column(0), column(20_000), column(40_000)], { theme: 'navy' }));
    expect(svg).toContain('data-wg-theme="navy"');
    expect(svg).not.toContain('wg-lift-chip');
    expect(svg).toContain('Lift w*');
  });

  it('labels miles in imperial', () => {
    expect(routeSectionSvg(input([column(0), column(40_000)], { system: 'imperial' }))).toContain('mi of route');
  });

  it('marks the crux at the ground each column must clear', () => {
    const columns = [column(0), column(10_000), column(20_000, { liftMslM: 1700 }), column(30_000), column(40_000)];
    const crux = (svg: string) => svg.match(/class="route-section-crux-label">([^<]*)</)?.[1];
    expect(crux(routeSectionSvg(input(columns, { height: 220 })))).toBe('1,100 m');
    // A ridge between the columns: the clearance is over it, and a stretch of unknown ground is no crux.
    expect(crux(routeSectionSvg(input(columns.map(item => item.atM === 20_000 ? { ...item, clearM: 1200 } : item), { height: 220 })))).toBe('500 m');
    expect(crux(routeSectionSvg(input(columns.map(item => item.atM === 20_000 ? { ...item, clearM: NaN } : item), { height: 220 })))).toBe('1,600 m');
  });

  it('stands the crux arrow on the ridge it clears, not in the air over the sample', () => {
    const columns = [column(0), column(10_000), column(20_000, { liftMslM: 1700, clearM: 1200 }), column(30_000), column(40_000)];
    const ground = [...columns.map(item => ({ atM: item.atM, m: item.groundM })), { atM: 23_000, m: 1200 }].sort((a, b) => a.atM - b.atM);
    const svg = routeSectionSvg(input(columns, { height: 220, ground }));
    const vertices = [...svg.match(/d="([^"]*)" class="route-section-ground"/)![1]!.matchAll(/L([\d.]+) ([\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])] as const);
    const ridge = vertices.reduce((a, b) => b[1] < a[1] ? b : a);
    const arrow = svg.match(/class="route-section-crux"><path d="M([\d.]+) ([\d.]+)V/)!;
    expect(Number(arrow[1])).toBeCloseTo(ridge[0], 1);
    expect(Number(arrow[2])).toBeCloseTo(ridge[1] - 1, 1);
  });
});

it('marks incomplete hazard inputs and includes the final approach clearance', () => {
  const columns = [column(0), column(10_000), column(20_000), column(30_000), column(40_000, { clearM: 1900 })];
  const svg = routeSectionSvg(input(columns, { height: 400 }));
  expect(svg).toContain('route-section-crux');
  expect(svg).toContain('300 m');
  const missing = routeSectionSvg(input([column(0, { hazard: 'hazard-data-missing' }), column(40_000)]));
  expect(missing).toContain('fill="url(#route-section-missing)"');
  expect(missing).not.toContain('fill="url(#route-section-hazard)"');
});
