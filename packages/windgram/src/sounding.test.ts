import { describe, expect, it } from 'vitest';
import { ReconstructedProfileWorkspace } from '@av/soaring';
import { dewPointFromMixingRatioC, mixingRatioFromDewPointKgKg, THERMODYNAMIC_CONSTANTS as C } from '@av/thermodynamics';
import { TERRAIN_COLUMN_PARAMETERS } from '../../contracts/src/methods.ts';
import { SCENARIOS } from './fixtures/scenarios.ts';
import { scenarioForecast } from './fixtures/sounding.ts';
import type { PublishedForecastHour } from './internal-meteo.ts';
import { renderSounding, soundingKeyMarkup } from './sounding.ts';
import { isBelowGroundBridgeExceeded, MAX_BELOW_GROUND_M, parcelLclM, parcelTrace, saturatedLapseKPerM, soundingColumn, triggerTemperatureC } from './sounding-physics.ts';
import { formatWindgramReading } from './windgram-readout.ts';
import { readWindgram } from './windgram-inspector.ts';
import { buildWindgramView } from './windgram-view.ts';
import { effectiveHourUsableLiftTopM } from './windgram-climb.ts';
import { convectiveCloudBaseM } from './windgram-clouds.ts';

const scenario = (id: string) => scenarioForecast(SCENARIOS.find(s => s.id === id) ?? SCENARIOS[0]!);
const afternoon = (id: string): PublishedForecastHour => scenario(id).hours[14]!;
const withFloor = (hour: PublishedForecastHour, floorM: number): PublishedForecastHour => ({ ...hour, fineTerrainM: floorM });

describe('Sounding physics', () => {
  it('follows the pseudo-adiabat: 20 °C at 1000 hPa reaches about −8.5 °C at 500 hPa', () => {
    let t = 20, p = 1000;
    while (p > 500) {
      const dz = 5;
      t -= saturatedLapseKPerM(t, p) * dz;
      p *= Math.exp(-C.gravityMps2 * dz / (C.dryAirGasConstantJkgK * (t + C.kelvinOffset)));
    }
    expect(t).toBeCloseTo(-8.5, 0);
  });

  it('starts the parcel where the lift model does, on, above and below model ground', () => {
    const hour = afternoon(SCENARIOS[0]!.id), h0 = hour.modelTerrainM!;
    expect(soundingColumn(hour)!.parcel).toEqual({ t: hour.surface.temperatureC, td: hour.surface.dewPointC });
    const levels = hour.levels.filter(l => l.heightM! > h0).map(l => ({ heightM: l.heightM!, temperatureC: l.temperatureC! }));
    const workspace = new ReconstructedProfileWorkspace(1, levels.length);
    workspace.admit(0, { terrainM: h0, surfaceTemperatureC: hour.surface.temperatureC!, surfacePressureHpa: hour.surfacePressureHpa!,
      humidity: { dewPointC: hour.surface.dewPointC! }, sensibleHeatFluxWm2: 200, latentHeatFluxWm2: 0, levels }, levels.length);
    expect(MAX_BELOW_GROUND_M).toBe(TERRAIN_COLUMN_PARAMETERS.maximumBelowGroundExtrapolationM);
    for (const floor of [h0 + 600, h0 - 400, h0 - 999, h0 - 1000]) {
      expect(workspace.reconstruct(Uint32Array.of(0), Float64Array.of(1), 0, 1, floor, MAX_BELOW_GROUND_M)).toBe(true);
      expect(soundingColumn(withFloor(hour, floor))!.parcel!.t).toBeCloseTo(workspace.environmentAtGroundC + workspace.donorSurfaceExcessC(0), 9);
    }
    // Past the bridge the batch reads clearance lift: no parcel.
    expect(soundingColumn(withFloor(hour, h0 - 1001))!.parcel).toBeNull();
  });

  it('rises dry at 9.8 K/km and turns saturated at the cloud base', () => {
    const column = soundingColumn(afternoon(SCENARIOS[0]!.id))!, base = column.floorM + 1000;
    const trace = parcelTrace(column, base, column.floorM + 2000);
    const at = (z: number) => trace.find(p => Math.abs(p.z - z) < 1e-6)!.t;
    expect(at(column.floorM) - at(base)).toBeCloseTo(9.8, 6);
    expect(at(base) - at(base + 1000)).toBeGreaterThan(3);
    expect(at(base) - at(base + 1000)).toBeLessThan(9);
    expect(parcelTrace(column, null, column.floorM + 500).at(-1)!.t).toBeCloseTo(column.parcel!.t - 4.9, 6);
  });

  it('finds the parcel\'s own LCL where its dry ascent saturates', () => {
    const column = soundingColumn(afternoon(SCENARIOS[0]!.id))!, lcl = parcelLclM(column)!;
    const r = mixingRatioFromDewPointKgKg(column.parcel!.td, column.pressure(column.floorM));
    const at = parcelTrace(column, null, lcl).at(-1)!;
    expect(dewPointFromMixingRatioC(r, column.pressure(lcl))).toBeCloseTo(at.t, 0);
    expect(parcelLclM({ ...column, parcel: null })).toBeNull();
  });

  it('puts the trigger temperature above the morning surface temperature', () => {
    const morning = scenario(SCENARIOS[0]!.id).hours[8]!, column = soundingColumn(morning)!;
    const trigger = triggerTemperatureC(column, column.floorM + 4000);
    expect(trigger).not.toBeNull();
    expect(trigger!).toBeGreaterThan(column.parcel!.t);
  });
});

describe('Sounding scene', () => {
  const draw = (hours: readonly PublishedForecastHour[], index: number, system: 'metric' | 'imperial' = 'metric') =>
    renderSounding({ hours, index, width: 360, height: 300, system, southern: false, theme: 'paper', daylight: null, label: 'Sat 14:00' });

  it('draws the air, dew point, parcel, thermal layer and the Windgram top of lift on every daylight hour', () => {
    for (const s of SCENARIOS) {
      const hours = scenarioForecast(s).hours;
      for (let i = 10; i <= 16; i++) {
        const { svg } = draw(hours, i);
        expect(svg).toContain('wg-sounding-air');
        expect(svg).toContain('wg-sounding-dew');
        const tol = effectiveHourUsableLiftTopM(hours[i]!);
        if (tol !== null && (hours[i]!.thermalVelocityMps ?? 0) > 0) expect(svg, `${s.id} ${i}`).toContain('wg-tol-core');
        const base = convectiveCloudBaseM(hours[i]!);
        if (base !== null) expect(svg, `${s.id} ${i}`).toContain('Cloud base');
      }
    }
  });

  it('keeps the axes fixed across the day and reads values under the pointer', () => {
    const hours = scenario(SCENARIOS[0]!.id).hours;
    const labels = (svg: string) => [...svg.matchAll(/class="wg-sounding-label">([^<]+)</g)].map(m => m[1]).join();
    expect(labels(draw(hours, 9).svg)).toBe(labels(draw(hours, 15).svg));
    const read = draw(hours, 14).readAt(150)!;
    expect([read.height, read.air, read.dew, read.wind].join(' · ')).toMatch(/^[\d,]+ m · -?\d+ °C · -?\d+ °C · [NESW]{1,3} \d+ km\/h$/);
    expect(draw(hours, 14).readAt(-5)).toBeNull();
    const imperial = draw(hours, 14, 'imperial');
    expect(`${imperial.readAt(150)!.height} ${imperial.readAt(150)!.air}`).toMatch(/ ft -?\d+ °F$/);
    // The freezing line draws whatever the unit step.
    expect(imperial.svg).toContain('wg-sounding-freezing');
    expect(draw(hours, 14, 'metric').svg).toContain('class="wg-sounding-label wg-sounding-unit">m MSL<');
    expect(imperial.svg).toContain('class="wg-sounding-label wg-sounding-unit">ft MSL<');
  });

  it('omits altitude tick labels within 16 px of the plot top so they do not overlap the MSL unit header', () => {
    const hours = scenario(SCENARIOS[0]!.id).hours.map(hour => ({
      ...hour,
      levels: hour.levels.filter(l => l.heightM !== null && l.heightM <= 4000)
    }));
    // At height 260 (top = 8), the 3,500 m tick sits at y <= top + 16 (24 px): its grid line draws, its label is omitted.
    const { svg } = renderSounding({ hours, index: 14, width: 360, height: 260, system: 'metric', southern: false, theme: 'paper', daylight: null, label: 'Sat 14:00' });
    const gridYs = [...svg.matchAll(/<path class="wg-grid" d="M40 ([\d.]+)H330"\/>/g)].map(m => Number(m[1]));
    expect(Math.min(...gridYs)).toBeLessThanOrEqual(24);
    expect(svg).not.toContain('class="wg-sounding-label">3,500<');
    expect(svg).toContain('class="wg-sounding-label">3,000<');
  });

  it('hides air below a raised floor and draws an empty plot without levels', () => {
    const hours = scenario(SCENARIOS[0]!.id).hours, h0 = hours[14]!.modelTerrainM!;
    const raised = hours.map(hour => withFloor(hour, h0 + 800));
    expect(draw(raised, 14).svg).not.toContain('wg-sounding-below');
    const lowered = hours.map(hour => withFloor(hour, h0 - 300));
    expect(draw(lowered, 14).svg).toContain('wg-sounding-below');
    const empty = draw(hours.map(hour => ({ ...hour, levels: [] })), 14);
    expect(empty.svg).not.toContain('wg-sounding-air');
    expect(empty.readAt(150)).toBeNull();
    // A floor near the profile top leaves no window: an empty plot, never NaN.
    const high = draw(hours.map(hour => withFloor(hour, hour.levels.at(-1)!.heightM! - 200)), 14);
    expect(high.svg).not.toContain('NaN');
    expect(high.svg).not.toContain('wg-sounding-air');
  });

  it('shades storm CAPE only on cumulus hours with storm-grade CAPE, and flips barbs south of the equator', () => {
    const hours = scenario(SCENARIOS[0]!.id).hours;
    const cu = hours.findIndex(hour => convectiveCloudBaseM(hour) !== null && (hour.thermalVelocityMps ?? 0) > 0);
    expect(cu).toBeGreaterThan(-1);
    const withCape = (cape: number) => hours.map(hour => ({ ...hour, surface: { ...hour.surface, capeJkg: cape } }));
    expect(draw(withCape(0), cu).svg).not.toContain('wg-sounding-storm');
    expect(draw(withCape(0).map(hour => ({ ...hour, stormLevel: 3 })), cu).svg).not.toContain('wg-sounding-storm');
    // Mixed-layer CAPE (ICON, capeFactor = 1.5): 700 * 1.5 = 1050 >= 1000 triggers storm CAPE shading; unscaled 700 does not.
    expect(renderSounding({ hours: withCape(700), index: cu, width: 360, height: 300, system: 'metric', southern: false, theme: 'paper', daylight: null, label: 'Sat 14:00' }).svg).not.toContain('wg-sounding-storm');
    expect(renderSounding({ hours: withCape(700), index: cu, width: 360, height: 300, system: 'metric', southern: false, theme: 'paper', daylight: null, label: 'Sat 14:00', capeFactor: 1.5 }).svg).toContain('wg-sounding-storm');
    const south = renderSounding({ hours, index: 14, width: 360, height: 300, system: 'metric', southern: true, theme: 'navy', daylight: null, label: '' });
    const barbs = (svg: string) => svg.match(/class="wg-barb-(?:ok|mod|caution|danger|pennant)">.*?<\/g>/g) ?? [];
    expect(barbs(south.svg).length).toBeGreaterThan(0);
    expect(barbs(south.svg)).not.toEqual(barbs(draw(hours, 14).svg));
  });

  it('bends a blue hour\'s parcel at its own LCL, and a cumulus hour\'s at the drawn cloud base', () => {
    const hours = scenario(SCENARIOS[0]!.id).hours;
    const cu = hours.findIndex(hour => convectiveCloudBaseM(hour) !== null && (hour.thermalVelocityMps ?? 0) > 0);
    // The whole parcel line's x step per 25 m (to the top of lift and faded above it): constant while dry, shrinking once saturated.
    const steps = (svg: string) => {
      const d = [...svg.matchAll(/class="wg-sounding-parcel[^"]*" d="([^"]+)"/g)].map(m => m[1]).join('');
      const pts = [...new Map([...d.matchAll(/[ML]([\d.-]+) ([\d.-]+)/g)].map(m => [m[0].slice(1), [+m[1]!, +m[2]!] as const])).values()];
      return pts.slice(1).map((p, i) => (p[0] - pts[i]![0]) / (pts[i]![1] - p[1]));
    };
    const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
    const bends = (svg: string) => { const s = steps(svg), q = Math.floor(s.length / 4); return mean(s.slice(-q)) - mean(s.slice(0, q)) > 0.1; };
    const blue = hours.map(hour => ({ ...hour, effectiveCloudLimitM: null, surfaceLclM: null, mixedLayerLclM: null, cloudCapped: false, overdeveloped: false }));
    expect(convectiveCloudBaseM(blue[cu]!)).toBeNull();
    expect(parcelLclM(soundingColumn(blue[cu]!)!)!).toBeLessThan(soundingColumn(blue[cu]!)!.topM);
    expect(bends(draw(blue, cu).svg)).toBe(true);
    expect(bends(draw(hours, cu).svg)).toBe(true);
  });

  it('draws the map\'s bolt at a storm hour, lift or not', () => {
    // A raining hour: no thermal, so no parcel, cumulus base or shading.
    const hours = scenario(SCENARIOS[0]!.id).hours.map(hour => ({ ...hour, thermalVelocityMps: 0 }));
    const at = (level: number | null) => draw(hours.map(hour => ({ ...hour, stormLevel: level })), 14).svg;
    expect([0, 2, 3, null].map(level => /class="wg-storm-bolt"><title>Storm<\/title>/.test(at(level)))).toEqual([false, true, true, false]);
    expect([0, 2, 3, null].map(level => at(level).includes('aria-label="Sounding, Sat 14:00, storm"'))).toEqual([false, true, true, false]);
    expect(at(2)).not.toContain('wg-sounding-storm');
  });

  it('keys every mark', () => {
    expect(soundingKeyMarkup('paper', 'metric', false)).toMatch(/>Profile<.*Air.*Dew point.*Thermal.*>Lift and storms<.*Lift.*Storm CAPE.*Top of lift.*Cloud base/);
    expect(soundingKeyMarkup('paper', 'metric', false)).toContain('class="windgram wg-sounding" data-wg-theme="paper"');
    expect(soundingKeyMarkup('paper', 'metric', false)).not.toContain('wg-storm-bolt');
    expect(soundingKeyMarkup('paper', 'metric', false)).toMatch(/>Wind \(km\/h\)<.*>Calm<.*>88\+</);
    expect(soundingKeyMarkup('navy', 'imperial', true, true)).toMatch(/Storm CAPE.*wg-storm-bolt.*Storm<\/span>/);
  });

  it('surfaces a subtle Valley ceiling note in Sounding and Windgram readout only on per-point belowGroundBridgeExceeded', () => {
    const base = scenario(SCENARIOS[0]!.id);
    const h0 = base.hours[14]!.modelTerrainM!;
    // Normal floor with fineTerrainM within 1,000 m: parcel intact, no note.
    const normal = base.hours.map(hour => ({ ...hour, fineTerrainM: h0 - 200, belowGroundBridgeExceeded: false }));
    expect(isBelowGroundBridgeExceeded(normal[14]!)).toBe(false);
    expect(soundingColumn(normal[14]!)!.parcel).not.toBeNull();
    expect(draw(normal, 14).svg).not.toContain('Valley ceiling');

    // Absent fineTerrainM on plains/coasts/retained builds (/profile false or omitted): parcel intact, no note.
    for (const flag of [false, undefined] as const) {
      const noFine = base.hours.map(hour => ({ ...hour, fineTerrainM: null, ...(flag !== undefined ? { belowGroundBridgeExceeded: flag } : {}) }));
      expect(isBelowGroundBridgeExceeded(noFine[14]!)).toBe(false);
      expect(soundingColumn(noFine[14]!)!.parcel).not.toBeNull();
      expect(draw(noFine, 14).svg).not.toContain('Valley ceiling');
    }

    // Deep valley >1,000 m below model ground: Sounding and Windgram readout surface the note.
    const valley = base.hours.map(hour => ({ ...hour, fineTerrainM: h0 - 1001 }));
    expect(isBelowGroundBridgeExceeded(valley[14]!)).toBe(true);
    const valleySvg = draw(valley, 14).svg;
    expect(valleySvg).toContain('Valley ceiling');
    expect(valleySvg).toContain('aria-label="Sounding, Sat 14:00, valley ceiling"');

    // Per-point /profile belowGroundBridgeExceeded: true (before siteTerrain loads) suppresses the parcel and shows the note.
    const fromProfile = base.hours.map(hour => ({ ...hour, fineTerrainM: null, belowGroundBridgeExceeded: true }));
    expect(isBelowGroundBridgeExceeded(fromProfile[14]!)).toBe(true);
    expect(soundingColumn(fromProfile[14]!)!.parcel).toBeNull();
    expect(draw(fromProfile, 14).svg).toContain('Valley ceiling');

    const view = buildWindgramView({ ...base, hours: valley }, { timeZone: base.site.timeZone, unitSystem: 'metric' });
    const reading = readWindgram(view, 14, h0);
    expect(reading.belowGroundBridgeExceeded).toBe(true);
    expect(formatWindgramReading(view, reading, 'surface')).toContain('Valley ceiling (>1,000 m below model ground)');
  });
});
