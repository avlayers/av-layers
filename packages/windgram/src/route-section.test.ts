import { cappedPeakNetClimbMps, CLIMB_BANDS, climbBandForNet, peakNetClimbMps } from '@av/contracts/units';
import { describe, expect, it } from 'vitest';
import { routeSectionLayout, routeSectionSvg, type RouteSectionColumn, type RouteSectionInput } from './route-section.ts';

const column = (atM: number, over: Partial<RouteSectionColumn> = {}): RouteSectionColumn => ({
  atM, groundM: 600, covered: true, liftMslM: 2200, thermalTopM: 2400, lclM: 2300, cloudBaseM: null, overdeveloped: false, lowCloud: false,
  noLift: false, night: false, liftAglM: null, climbMps: 2, wStarMps: 2.5, windFromDeg: 270, windMps: 6, hazard: null, advisories: [],
  surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null, ...over
});
const input = (columns: RouteSectionColumn[], over: Partial<RouteSectionInput> = {}): RouteSectionInput => ({
  width: 360, height: 124, lengthM: 40_000, columns, ground: columns.map(item => ({ atM: item.atM, m: item.groundM })),
  turnpoints: [{ atM: 0, time: '12:00' }, { atM: 20_000, time: '13:00' }, { atM: 40_000, time: '14:00' }], system: 'metric', southern: false, ...over
});

describe('routeSectionSvg', () => {
  it('breaks terrain at missing samples and preserves the known edges of each run', () => {
    const data = input([600, 800, NaN, 1000, 900].map((groundM, i) => column(i * 10_000, { groundM })));
    const { groundAt } = routeSectionLayout(data);
    expect([5000, 10_000, 30_000, 35_000].map(groundAt)).toEqual([700, 800, 1000, 950]);
    for (const at of [15_000, 20_000, 25_000]) expect(groundAt(at)).toBeNaN();
    const svg = routeSectionSvg(data);
    expect(svg.match(/class="route-section-ground"/g)).toHaveLength(2);
    expect(svg).not.toContain('NaN');
  });

  it('draws wind rows by height in place of the boundary-layer barbs, and the night after sunset', () => {
    const winds = [0, 20_000, 40_000].flatMap(atM => [1000, 1800, 2600].map(heightM => ({ atM, heightM, fromDeg: 270, mps: 8 })));
    const svg = routeSectionSvg(input([column(0), column(20_000), column(40_000)], { height: 220, winds, sunsetAtM: 30_000 }));
    expect(svg.match(/wg-barb-native/g)).toHaveLength(9);
    expect(svg).not.toContain('Boundary-layer mean wind');
    expect(svg).toContain('route-section-sunset');
    expect(routeSectionSvg(input([column(0, { covered: false, pending: true })]))).toContain('route-section-pending');
    // Wind barbs stop at the last reached column. The chart keeps full contrast.
    expect(routeSectionSvg(input([column(0), column(40_000)], { unreachedAtM: 0 }))).not.toContain('unreached');
    const barbs = (over: Partial<RouteSectionInput>) => routeSectionSvg(input([0, 10_000, 20_000, 30_000, 40_000].map(atM => column(atM)), { width: 720, ...over })).match(/wg-barb-native/g)?.length ?? 0;
    expect(barbs({ unreachedAtM: 20_000 })).toBeLessThan(barbs({}));
    const blocked = input([0, 10_000, 20_000, 30_000, 40_000].map(atM => column(atM)), { width: 720, unreachedAtM: 20_000 }), edge = routeSectionLayout(blocked).x(20_000);
    expect([...routeSectionSvg(blocked).matchAll(/translate\(([\d.]+) [^)]*\)" class="wg-barb-native/g)].every(([, at]) => Number(at) <= edge)).toBe(true);
    // The unreached goal has no lift value. The start keeps its own.
    const rows = routeSectionSvg(input([column(0, { climbMps: 1.7 }), column(20_000, { climbMps: 3.1 }), column(40_000, { climbMps: 3.1 })], { unreachedAtM: 0 }));
    expect([...rows.matchAll(/text-anchor="middle" class="wg-lift"[^>]*>([^<]*)</g)].map(([, lift]) => lift)).toEqual(['1.7', '—', '—']);
    // Inclusive mid-leg / goal cutoff suppresses the barb and lift row at unreachedAtM itself.
    const inclusive = input([0, 10_000, 20_000, 30_000, 40_000].map(atM => column(atM)), { width: 720, unreachedAtM: 20_000, unreachedInclusive: true });
    expect([...routeSectionSvg(inclusive).matchAll(/translate\(([\d.]+) [^)]*\)" class="wg-barb-native/g)].every(([, at]) => Number(at) < edge)).toBe(true);
    const blockedGoal = routeSectionSvg(input([column(0, { climbMps: 1.7 }), column(20_000, { climbMps: 2.2 }), column(40_000, { climbMps: 3.1 })], { unreachedAtM: 40_000, unreachedInclusive: true }));
    expect([...blockedGoal.matchAll(/text-anchor="middle" class="wg-lift"[^>]*>([^<]*)</g)].map(([, lift]) => lift)).toEqual(['1.7', '2.2', '—']);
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
    const svg = routeSectionSvg(input([column(0), column(10_000), column(20_000, { liftMslM: null, climbMps: null, wStarMps: null, hazard: 'storm' }), column(30_000), column(40_000)]));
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
      { height: 220, crux: { atM: 20_000, groundM: 600, clearanceM: 500 } }));
    expect(svg).toContain('data-sky-cover="ovc"');
    expect(svg).toContain('route-section-rain');
    expect(svg).toContain('route-section-crux');
    expect(svg).toContain('Peak net');
    expect(svg).toContain('data-wg-theme="paper"');
    expect(svg).toContain('wg-lift-chip');
    expect(svg).toContain('data-cursor-readout');
    expect(svg).not.toContain('<title>Hazard');
  });

  it('reads and colours the peak net climb below cloud base', () => {
    const capped = cappedPeakNetClimbMps(2.5, 2200, 1600, 700)!;
    const svg = routeSectionSvg(input([column(0, { climbMps: peakNetClimbMps(2.5) }), column(20_000, { climbMps: capped, cloudBaseM: 700 }), column(40_000, { climbMps: null, wStarMps: 0.5 })]));
    expect([...svg.matchAll(/text-anchor="middle" class="wg-lift"[^>]*>([^<]*)</g)].map(([, lift]) => lift)).toEqual(['3.9', capped.toFixed(1), '—']);
    expect([...svg.matchAll(/class="wg-lift-chip ([^"]*)"/g)].map(([, band]) => band)).toEqual(['wg-climb-strong', climbBandForNet(capped)!.className]);
    expect(climbBandForNet(capped)!.className).not.toBe('wg-climb-strong');
  });

  it.each([700, 850])('tops the dome in the Peak net chip\'s band under a %i m cloud base, on the model\'s ground', cloudBaseM => {
    const climbMps = cappedPeakNetClimbMps(2, 2400, 1800, cloudBaseM), bands = CLIMB_BANDS.map(band => band.className as string);
    const svg = routeSectionSvg(input([0, 20_000, 40_000].map(atM => column(atM, { liftMslM: 2400, thermalTopM: 2500, lclM: cloudBaseM, cloudBaseM, wStarMps: 2, climbMps }))));
    const dome = [...svg.matchAll(/<path d="[^"]*" class="(wg-climb-[a-z-]+)"/g)].map(([, band]) => bands.indexOf(band!));
    expect(Math.max(...dome)).toBe(bands.indexOf(climbBandForNet(climbMps)!.className));
  });

  it('draws the top of lift at cloud base when cloud sets the ceiling', () => {
    const data = input([0, 20_000, 40_000].map(atM => column(atM, { liftMslM: 2400, cloudBaseM: 700, lclM: 700 })), { height: 280 });
    const layout = routeSectionLayout(data), svg = routeSectionSvg(data, layout);
    const ys = [...svg.match(/d="([^"]*)"\s+class="wg-tol-core"/)![1]!.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(([, y]) => Number(y));
    expect(ys.length).toBeGreaterThan(1);
    expect(ys.every(y => Math.abs(y - layout.y(700)) < 0.2)).toBe(true);
    const barbY = Number(svg.match(/translate\([\d.]+ ([\d.]+)\)" class="wg-barb-native/)?.[1]);
    expect(barbY).toBeCloseTo(Math.min(layout.y(600) - 10, layout.y(650)), 1);
    expect(Math.abs(barbY - Math.min(layout.y(600) - 10, layout.y(1500)))).toBeGreaterThan(1);
  });

  it('keeps navy axes free of lift chips', () => {
    const svg = routeSectionSvg(input([column(0), column(20_000), column(40_000)], { theme: 'navy' }));
    expect(svg).toContain('data-wg-theme="navy"');
    expect(svg).not.toContain('wg-lift-chip');
    expect(svg).toContain('Peak net');
  });

  it('labels miles in imperial', () => {
    expect(routeSectionSvg(input([column(0), column(40_000)], { system: 'imperial' }))).toContain('mi of route');
  });

  it('draws the crux it is given from the ground to the ceiling line over it, and none without one', () => {
    // A 1,200 m ridge at 23 km under a ceiling falling from 2,200 m at 20 km to 1,700 m at 30 km: 2,050 m over the ridge.
    const columns = [column(0), column(10_000), column(20_000), column(30_000, { liftMslM: 1700 }), column(40_000)];
    const ground = [...columns.map(item => ({ atM: item.atM, m: item.groundM })), { atM: 23_000, m: 1200 }].sort((a, b) => a.atM - b.atM);
    const svg = routeSectionSvg(input(columns, { height: 220, ground, crux: { atM: 23_000, groundM: 1200, clearanceM: 850 } }));
    const points = (name: string) => [...svg.match(new RegExp(`d="([^"]*)" class="${name}"`))![1]!.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])] as const);
    const at = (line: (readonly [number, number])[], x: number) => { const hi = line.findIndex(point => point[0] >= x), a = line[hi - 1]!, b = line[hi]!; return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); };
    const [, x, foot, head] = svg.match(/class="route-section-crux"><path d="M([\d.]+) ([\d.]+)V([\d.]+)/)!.map(Number);
    const ridge = points('route-section-ground').slice(1).reduce((a, b) => b[1] < a[1] ? b : a);
    expect(x).toBeCloseTo(ridge[0], 1);
    expect(foot! + 1).toBeCloseTo(ridge[1], 1);
    expect(head! - 1).toBeCloseTo(at(points('wg-tol-core'), x!), 1);
    expect(svg.match(/class="route-section-crux-label">([^<]*)</)?.[1]).toBe('850 m');
    expect(routeSectionSvg(input(columns, { height: 220, ground }))).not.toContain('route-section-crux');
    expect(routeSectionSvg(input(columns, { height: 220, ground, crux: null }))).not.toContain('route-section-crux');
  });
});

it('labels the crux as the route head does: rounded down, and a crest above the ceiling in red over the crest', () => {
  // Ceiling 2200 m over ground at `2200 − gap` at the middle turnpoint.
  const flat = [column(0), column(10_000), column(20_000), column(30_000), column(40_000)];
  const crux = (gapM: number, system: 'metric' | 'imperial') => {
    const svg = routeSectionSvg(input(flat, { height: 400, system, crux: { atM: 20_000, groundM: 2200 - gapM, clearanceM: gapM } }));
    return { svg, label: svg.match(/class="route-section-crux-label">([^<]*)</)?.[1], below: svg.includes('class="route-section-crux" data-below=""') };
  };
  expect([-40, -210, 140].map(gap => crux(gap, 'metric').label)).toEqual(['−50 m', '−250 m', '100 m']);
  expect([-40, -210, 140].map(gap => crux(gap, 'imperial').label)).toEqual(['−200 ft', '−700 ft', '400 ft']);
  expect([-40, -210, 140].map(gap => crux(gap, 'metric').below)).toEqual([true, true, false]);
  // 40 m of room is under the arrow's 12 px; 40 m of deficit is drawn all the same.
  expect(crux(40, 'metric').label).toBeUndefined();
  // The pill sits in the sky over the crest, under the chart's top edge, and flips at the right edge.
  const pill = (svg: string) => { const [, x, y, w] = svg.match(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="15" rx="4" class="route-section-crux-back"/)!.map(Number); return { x: x!, y: y!, w: w! }; };
  const mark = (svg: string) => { const [, x, y] = svg.match(/data-below=""><path d="M([\d.]+) ([\d.]+)H/)!.map(Number); return { x: x! + 4, crest: y! + 8 }; };
  const mid = crux(-210, 'metric').svg;
  expect(pill(mid).y + 15).toBeLessThanOrEqual(mark(mid).crest);
  expect(pill(mid).x).toBeGreaterThan(mark(mid).x);
  const high = routeSectionSvg(input(flat, { height: 400, crux: { atM: 20_000, groundM: 9000, clearanceM: -6800 } }));
  expect(pill(high).y).toBeGreaterThan(40);
  const end = routeSectionSvg(input(flat, { height: 400, crux: { atM: 40_000, groundM: 2400, clearanceM: -200 } }));
  expect(pill(end).x + pill(end).w).toBeLessThan(mark(end).x);
});

it('keeps the crest pill beside its mark in clear sky, and draws the mark alone where there is none', () => {
  const pill = (svg: string) => { const m = svg.match(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="15" rx="4" class="route-section-crux-back"/)?.map(Number); return m ? { x: m[1]!, y: m[2]!, w: m[3]! } : null; };
  const markX = (svg: string) => Number(svg.match(/data-below=""><path d="M([\d.]+) /)![1]) + 4;
  const groundY = (svg: string, at: number) => {
    const line = [...svg.match(/d="([^"]*)" class="route-section-ground"/)![1]!.matchAll(/L([\d.]+) ([\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])] as const);
    const hi = Math.max(1, line.findIndex(point => point[0] >= at)), a = line[hi - 1]!, b = line[hi]!;
    return a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, (at - a[0]) / (b[0] - a[0])));
  };
  // A 2,410 m crest in the ground line under a 2,200 m ceiling: the highest thing in the frame, as a crest above the ceiling is.
  const pills: string[] = [];
  for (const height of [124, 200, 400]) for (const system of ['metric', 'imperial'] as const) for (const crestAt of [0, 20_000, 40_000]) {
    const columns = [0, 10_000, 20_000, 30_000, 40_000].map(at => column(at, at === crestAt ? { groundM: 2410 } : {}));
    const svg = routeSectionSvg(input(columns, { height, system, crux: { atM: crestAt, groundM: 2410, clearanceM: -210 } })), name = `${height} ${system} ${crestAt}`, found = pill(svg);
    expect(svg, name).toContain('data-below=""');
    expect(svg, name).not.toContain('stroke-dasharray="1 3"');
    if (!found) continue;
    pills.push(name);
    const { x, y, w } = found, at = markX(svg);
    expect(y, name).toBeGreaterThanOrEqual(46 + 16);
    expect(x, name).toBeGreaterThanOrEqual(54);
    expect(x + w, name).toBeLessThanOrEqual(352);
    expect(Math.min(Math.abs(x - at), Math.abs(at - x - w)), name).toBeLessThanOrEqual(48.01);
    for (let px = x; px <= x + w; px += 1) expect(groundY(svg, px), name).toBeGreaterThan(y + 15);
  }
  expect(pills).toHaveLength(18);
  // A plateau as high as the crest on a short chart leaves no sky within reach: the mark stands alone.
  const plateau = routeSectionSvg(input([0, 10_000, 20_000, 30_000, 40_000].map(at => column(at, at % 40_000 ? { groundM: 2410 } : {})), { crux: { atM: 20_000, groundM: 2410, clearanceM: -210 } }));
  expect(plateau).toContain('data-below=""');
  expect(pill(plateau)).toBeNull();
  expect(plateau).not.toContain('route-section-crux-label');
  // Ground rising past the mark takes that side: the pill goes to the clear one.
  const slope = routeSectionSvg(input([column(0), column(10_000), column(20_000, { groundM: 2410 }), column(30_000, { groundM: 3000 }), column(40_000, { groundM: 3000 })], { height: 400, crux: { atM: 20_000, groundM: 2410, clearanceM: -210 } }));
  expect(pill(slope)!.x + pill(slope)!.w).toBeLessThan(markX(slope));
  // A crest known only from turnpoint ground lifts the scale, so its mark stays inside the plot.
  const hidden = routeSectionSvg(input([column(0), column(10_000), column(20_000), column(30_000), column(40_000)], { crux: { atM: 20_000, groundM: 3400, clearanceM: -1200 } }));
  expect(Number(hidden.match(/data-below=""><path d="M[\d.]+ ([\d.]+)H/)![1])).toBeGreaterThan(46);
  // A long deficit near the right edge goes left of its mark: −1,400 ft does not fit beside it.
  const wide = routeSectionSvg(input([0, 10_000, 20_000, 31_600, 40_000].map(at => column(at)), { height: 400, system: 'imperial', crux: { atM: 31_600, groundM: 2600, clearanceM: -400 } }));
  expect(wide).toContain('>−1,400 ft<');
  expect(pill(wide)!.x + pill(wide)!.w).toBeLessThan(markX(wide));
});

it('marks incomplete hazard inputs and a crux on the final approach', () => {
  const columns = [column(0), column(10_000), column(20_000), column(30_000), column(40_000)];
  const svg = routeSectionSvg(input(columns, { height: 400, crux: { atM: 40_000, groundM: 1900, clearanceM: 300 } }));
  expect(svg).toContain('route-section-crux');
  expect(svg).toContain('300 m');
  const missing = routeSectionSvg(input([column(0, { hazard: 'hazard-data-missing' }), column(40_000)]));
  expect(missing).toContain('fill="url(#route-section-missing)"');
  expect(missing).not.toContain('fill="url(#route-section-hazard)"');
});

it('threads custom idPrefix into all <defs> IDs and airspace fills while keeping route-section default', () => {
  const svg = routeSectionSvg(input(
    [column(0, { covered: false }), column(20_000, { precipMmHr: 1.2, hazard: 'storm' }), column(40_000)],
    {
      idPrefix: 'rs-7',
      airspace: [
        { tag: 'CTR', kind: 'ctl', boxed: true, fromM: 0, toM: 15_000, floorM: null, ceilingM: 1200 },
        { tag: 'R 1', kind: 'nogo', boxed: true, fromM: 15_000, toM: 30_000, floorM: null, ceilingM: 1500 },
        { tag: 'D 1', kind: 'danger', boxed: true, fromM: 30_000, toM: 40_000, floorM: null, ceilingM: 1500 }
      ],
      airspaceUnknown: [[0, 10_000]]
    }
  ));
  for (const suffix of ['plot', 'missing', 'hazard', 'rain', 'airspace-unknown', 'airspace-ctl', 'airspace-nogo', 'airspace-caution']) {
    expect(svg).toContain(`id="rs-7-${suffix}"`);
    expect(svg).toContain(`url(#rs-7-${suffix})`);
  }
  expect(svg).not.toMatch(/url\(#route-section-/);
});
