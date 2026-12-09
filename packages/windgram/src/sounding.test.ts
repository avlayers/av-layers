import { describe, expect, it } from 'vitest';
import { ReconstructedProfileWorkspace } from '@av/soaring';
import { THERMODYNAMIC_CONSTANTS as C } from '@av/thermodynamics';
import { SCENARIOS } from './fixtures/scenarios.ts';
import { scenarioForecast } from './fixtures/sounding.ts';
import type { PublishedForecastHour } from './internal-meteo.ts';
import { renderSounding, soundingKeyMarkup } from './sounding.ts';
import { MAX_BELOW_GROUND_M, parcelTrace, saturatedLapseKPerM, soundingColumn, triggerTemperatureC } from './sounding-physics.ts';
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
    for (const floor of [h0 + 600, h0 - 400, h0 - 999]) {
      expect(workspace.reconstruct(Uint32Array.of(0), Float64Array.of(1), 0, 1, floor, MAX_BELOW_GROUND_M)).toBe(true);
      const excess = hour.surface.temperatureC! - (levels[0]!.temperatureC + Math.max(0, Math.min(C.dryLapseRateKperM,
        (levels[0]!.temperatureC - levels[1]!.temperatureC) / (levels[1]!.heightM - levels[0]!.heightM))) * (levels[0]!.heightM - h0));
      expect(soundingColumn(withFloor(hour, floor))!.parcel!.t).toBeCloseTo(workspace.environmentAtGroundC + excess, 9);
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

  it('puts the trigger temperature above the morning surface temperature', () => {
    const morning = scenario(SCENARIOS[0]!.id).hours[8]!, column = soundingColumn(morning)!;
    const trigger = triggerTemperatureC(column, column.floorM + 4000);
    expect(trigger).not.toBeNull();
    expect(trigger!).toBeGreaterThan(column.parcel!.t);
  });
});

describe('Sounding scene', () => {
  const draw = (hours: readonly PublishedForecastHour[], index: number, system: 'metric' | 'imperial' = 'metric') =>
    renderSounding({ hours, index, width: 360, height: 300, system, southern: false, theme: 'paper', daylight: null, label: 'Sat 2p' });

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
    expect(read).toMatch(/^[\d,]+ m · -?\d+ °C · -?\d+ °C · \d+ km\/h$/);
    expect(draw(hours, 14).readAt(-5)).toBeNull();
    expect(draw(hours, 14, 'imperial').readAt(150)).toMatch(/ ft · -?\d+ °F/);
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
  });

  it('keys every mark', () => {
    expect(soundingKeyMarkup()).toMatch(/Air.*Dew point.*Thermal.*Lift.*Storm.*Top of lift.*Cloud base/);
  });
});
