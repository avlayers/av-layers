// Synthetic soundings: a scenario's background column, diurnal mixing and moisture become one local day of chart hours.

import type { DisplayUnits } from '@av/client';
import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import { PRECIP_STORM } from '@av/contracts/wind-data';
import { deriveNativeColumnDiagnostics, deriveSoaringViews, SINK_RATE_MPS, stormBolt, usableLiftTopM, windFromComponents } from '@av/soaring';
import { solarFluxFactor } from '@av/solar';
import {
  dewPointFromMixingRatioC, mixingRatioFromDewPointKgKg, omegaFromGeometricWPaS, relativeHumidityFromTempAndDewpointPercent,
  saturationMixingRatioGPerKg, THERMODYNAMIC_CONSTANTS as C,
} from '@av/thermodynamics';
import { saturatedLapseKPerM } from '../sounding-physics.ts';
import { localInstantMs, type PublishedForecastHour, type SiteForecast } from '../internal-meteo.ts';

/** [height m AGL, speed kt, direction from °]; linear between nodes, held beyond the ends. */
export type Winds = readonly (readonly [number, number, number])[];
/** [top m AGL, value]; each value holds from the previous top up to this one. */
type Steps = readonly (readonly [number, number])[];

export interface Scenario {
  readonly id: string;
  readonly title: string;
  /** Unit-aware synoptic setup and inputs that set the day apart. */
  readonly note: (units: DisplayUnits) => string;
  /** Local date at the fixture site (YYYY-MM-DD). */
  readonly date: string;
  readonly terrainM: number;
  /** Dawn and afternoon surface temperatures, °C. */
  readonly tMin: number;
  readonly tMax: number;
  /** Surface dewpoint, °C; the mixed layer keeps its mixing ratio. */
  readonly dewC: number;
  /** Clear-sky noon sensible heat flux, W/m². */
  readonly heatWm2: number;
  /** Residual-layer temperature extrapolated to the surface, °C; tMin below it sets the night inversion. */
  readonly residualC: number;
  /** Background lapse rate, °C/km, upward from `residualC`. */
  readonly lapse: Steps;
  /** Dewpoint depression above the mixed layer, °C (default 12). */
  readonly dry?: Steps;
  readonly wind: Winds | ((hour: number) => Winds);
  /** Heating multiplier by local hour (cloud, fog, sea air). */
  readonly heat?: (hour: number) => number;
  /** Temperature change from advection, °C, by local hour and height AGL (sea air, fronts). */
  readonly advect?: (hour: number, aglM: number) => number;
  /** Change to the surface dewpoint, °C, by local hour, for air of another origin. */
  readonly dewShift?: (hour: number) => number;
  /** Forced dewpoint depression, °C, by local hour and height AGL. */
  readonly moist?: (hour: number, aglM: number) => number | undefined;
  /** Resolved vertical motion, m/s, by local hour and height AGL. */
  readonly ascent?: (hour: number, aglM: number) => number;
  readonly precip?: (hour: number) => number;
}

export const FIXTURE_SITE = { latitude: 37.65, longitude: -79.8, timeZone: 'America/New_York' } as const;

const LEVELS_AGL = [30, 100, 200, 350, 500, 700, 900, 1100, 1300, 1550, 1800, 2100, 2400, 2750, 3100, 3500, 4000, 4500, 5000, 5600, 6200, 7000, 8000, 9000, 10000];
const KT = 0.514444;
const G = C.gravityMps2, RD = C.dryAirGasConstantJkgK, K = C.kelvinOffset, DRY = C.dryLapseRateKperM;

const step = (steps: Steps, z: number, fallback: number) => steps.find(([top]) => z <= top)?.[1] ?? steps.at(-1)?.[1] ?? fallback;

function windAt(winds: Winds, z: number): [number, number] {
  const i = winds.findIndex(([h]) => h >= z);
  const [h0, s0, d0] = winds[Math.max(0, i - 1)] ?? winds[0]!, [h1, s1, d1] = winds[i < 0 ? winds.length - 1 : i]!;
  const f = h1 > h0 ? Math.min(1, Math.max(0, (z - h0) / (h1 - h0))) : 0;
  const uv = (s: number, d: number) => [-s * KT * Math.sin(d * Math.PI / 180), -s * KT * Math.cos(d * Math.PI / 180)];
  const [u0, v0] = uv(s0, d0), [u1, v1] = uv(s1, d1);
  return [u0! + f * (u1! - u0!), v0! + f * (v1! - v0!)];
}

/** Surface temperature lags the sun: a relaxation model with a 4 h time constant, scaled to tMin..tMax. */
function surfaceTemperatures(flux: readonly number[], heat: (h: number) => number, tMin: number, tMax: number) {
  const x: number[] = [];
  let state = 0;
  for (let i = 0; i < 96; i++) { // spin up one day in 30-minute steps, keep the second day's hours
    const h = (i / 2) % 24;
    state += 0.5 * ((flux[Math.floor(h)] ?? 0) * heat(Math.floor(h)) - state / 4);
    if (i >= 48 && i % 2 === 0) x.push(state);
  }
  const lo = Math.min(...x), hi = Math.max(...x);
  return x.map(v => tMin + (tMax - tMin) * (hi > lo ? (v - lo) / (hi - lo) : 0));
}

/** Surface-based CAPE: dry ascent to the LCL, then a pseudo-adiabat; positive area only. */
function surfaceCape(levels: readonly { heightM: number; temperatureC: number; pressureHpa: number }[], terrainM: number, t: number, td: number, p0: number) {
  const r0 = mixingRatioFromDewPointKgKg(Math.min(t, td), p0);
  let parcel = t, z = terrainM, cape = 0;
  for (const level of levels) {
    for (let zz = z; zz < level.heightM; zz += 50) {
      const dz = Math.min(50, level.heightM - zz);
      parcel -= saturationMixingRatioGPerKg(level.pressureHpa, parcel) / 1000 > r0 ? DRY * dz : dz * saturatedLapseKPerM(parcel, level.pressureHpa);
    }
    const excess = parcel - level.temperatureC;
    if (excess > 0) cape += G * excess / (level.temperatureC + K) * (level.heightM - z);
    z = level.heightM;
  }
  return cape;
}

const cover = (rh: number) => Math.round(Math.min(1, Math.max(0, (rh - 75) / 20)) * 100);
const cell = (value: number | null, support = 0) => ({
  value, status: value === null ? 'no-usable-lift' as const : 'valid' as const, support, interpolated: false, surfaceId: 'fixture',
});

/** Builds the scenario's 24 local hours at the fixture site. */
export function scenarioForecast(s: Scenario): SiteForecast {
  const { latitude, longitude, timeZone } = FIXTURE_SITE;
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const times = hours.map(h => localInstantMs(s.date, h, timeZone));
  const flux = times.map(ms => solarFluxFactor(latitude, longitude, ms + 1_800_000));
  const peakFlux = Math.max(...flux);
  const heat = s.heat ?? (() => 1);
  const surfaceT = surfaceTemperatures(flux, heat, s.tMin, s.tMax);
  const terrainM = s.terrainM;
  const p0 = 1013.25 * (1 - 2.25577e-5 * terrainM) ** 5.25588;
  const bgSurface = s.residualC;
  const background = (z: number) => {
    let t = bgSurface, base = 0;
    for (const [top, lapse] of s.lapse) {
      t -= lapse * (Math.min(z, top) - base) / 1000;
      if (z <= top) return t;
      base = top;
    }
    return t - (s.lapse.at(-1)?.[1] ?? 6.5) * (z - base) / 1000;
  };

  return {
    model: 'fixture',
    site: { latitude, longitude, timeZone },
    semantics: { capeLabel: 'Surface-based CAPE', gust: 'hourMax', precipitation: 'windowMeanRate' },
    hours: hours.map((h, i) => {
      const advect = (z: number) => s.advect?.(h, z) ?? 0;
      const t = surfaceT[i]! + advect(0);
      const sun = flux[i]! / peakFlux;
      const daylight = sun > 0;
      const sensible = daylight ? s.heatWm2 * sun * heat(h) : -15;
      const latent = daylight ? sensible / 1.5 : 0;
      const winds = typeof s.wind === 'function' ? s.wind(h) : s.wind;
      const [u10, v10] = windAt(winds, 10).map(c => c * (daylight ? 1 : 0.6)) as [number, number];
      const r0 = mixingRatioFromDewPointKgKg(s.dewC + (s.dewShift?.(h) ?? 0), p0);
      const td = Math.min(t, dewPointFromMixingRatioC(r0, p0));

      let p = p0, zPrev = 0, tPrev = t, mixed = t > bgSurface + advect(0);
      const column = LEVELS_AGL.map(z => {
        const nocturnal = background(z) + advect(z) + Math.min(0, t - bgSurface - advect(0)) * Math.exp(-z / 250);
        const parcel = t - DRY * z - 0.3;
        mixed &&= parcel >= nocturnal;
        const temperatureC = mixed ? parcel : nocturnal;
        p *= Math.exp(-G * (z - zPrev) / (RD * ((temperatureC + tPrev) / 2 + K)));
        zPrev = z; tPrev = temperatureC;
        const forced = s.moist?.(h, z);
        const mixedDew = Math.min(temperatureC, dewPointFromMixingRatioC(r0, p));
        const dewPointC = forced !== undefined ? temperatureC - forced
          : mixed ? Math.min(mixedDew, temperatureC - 2.5) // scattered cumulus at and above the LCL
          : z < 300 ? mixedDew : temperatureC - step(s.dry ?? [], z, 12);
        const [u, v] = windAt(winds, z);
        const w = s.ascent?.(h, z) ?? 0;
        return {
          pressureHpa: p, heightM: terrainM + z, temperatureC, dewPointC: Math.min(temperatureC, dewPointC),
          uWindMps: u, vWindMps: v, omegaPaS: w === 0 ? 0 : omegaFromGeometricWPaS(w, p, temperatureC), mixed,
        };
      });
      // Daytime mixing pulls wind inside the mixed layer most of the way to its layer mean.
      let mixedM = 0, sumU = 0, sumV = 0;
      if (daylight) column.forEach((l, j) => {
        if (!l.mixed) return;
        const dz = ((LEVELS_AGL[j + 1] ?? LEVELS_AGL[j]!) - (LEVELS_AGL[j - 1] ?? 0)) / 2; // thickness weighting
        mixedM += dz; sumU += l.uWindMps * dz; sumV += l.vWindMps * dz;
      });
      const meanU = sumU / mixedM, meanV = sumV / mixedM;
      const levels = column.map(({ mixed, ...level }) => mixed && daylight
        ? { ...level, uWindMps: 0.3 * level.uWindMps + 0.7 * meanU, vWindMps: 0.3 * level.vWindMps + 0.7 * meanV } : level);

      const diag = deriveNativeColumnDiagnostics({
        daylight, terrainM, surfaceTemperatureC: t, surfaceDewPointC: td, surfacePressureHpa: p0,
        sensibleHeatFluxWm2: sensible, latentHeatFluxWm2: latent, wind10mU: u10, wind10mV: v10,
        levels: levels.map(l => ({ heightM: l.heightM, temperatureC: l.temperatureC, pressureHpa: l.pressureHpa, dewPointC: l.dewPointC, uMps: l.uWindMps, vMps: l.vWindMps })),
      });
      const views = deriveSoaringViews({ ...diag, terrainM, wind10mU: u10, wind10mV: v10 });
      const support = (views.cumulus ? SUPPORT_CUMULUS : 0) | (views.overdeveloped ? SUPPORT_OVERDEVELOPED : 0) | (views.cloudCapped ? SUPPORT_CLOUD_CAPPED : 0);
      // Match V1's dry usable-lift-msl map field (1.2 m/s sink, uncapped by cloud base) so Dry lift top and climb domes agree.
      const liftTop = daylight ? usableLiftTopM({
        terrainM, thermalTopM: diag.thermalTopM, thermalVelocityMps: diag.thermalVelocityMps, effectiveCloudLimitM: diag.effectiveCloudLimitM
      }, SINK_RATE_MPS, false) : null;
      const rh = levels.map(l => relativeHumidityFromTempAndDewpointPercent(l.temperatureC, l.dewPointC));
      const surface = windFromComponents(u10, v10);
      // Daytime gusts bring down mixed-layer momentum plus a convective term; at night the surface layer decouples.
      const gust = Math.max(1.4 * (surface.speedMps ?? 0), daylight ? 0.9 * (views.blMeanWindSpeedMps ?? 0) : 0) + (daylight ? 1.2 * (diag.thermalVelocityMps ?? 0) : 0);
      const depth = diag.thermalDepthM ?? 0;
      const precip = s.precip?.(h) ?? 0;
      const cape = surfaceCape(levels, terrainM, t, td, p0);
      const stormLevel = stormBolt(precip, cape, { convectionResolving: false }) ? PRECIP_STORM : 0;

      return {
        validAt: new Date(times[i]!).toISOString(),
        modelTerrainM: terrainM,
        fineTerrainM: terrainM,
        surfacePressureHpa: p0,
        mapLift: { msl: cell(liftTop, support), agl: cell(liftTop === null ? null : liftTop - terrainM, support), mslM: liftTop, aglM: liftTop === null ? null : liftTop - terrainM, terrainM },
        surface: {
          temperatureC: t, dewPointC: td, windSpeedMps: surface.speedMps, windDirectionDeg: surface.directionDeg, windU: u10, windV: v10,
          windGustMps: gust, precipitationMmHr: precip, capeJkg: cape, pblHeightM: depth,
          cloudCoverTotalPercent: Math.max(...rh.map(cover)), cloudCoverLowPercent: Math.max(...rh.filter((_, j) => LEVELS_AGL[j]! < 2000).map(cover)),
        },
        levels,
        thermalTopM: diag.thermalTopM,
        nativeUsableLiftTopM: null,
        thermalVelocityMps: diag.thermalVelocityMps,
        surfaceLclM: diag.surfaceLclM,
        mixedLayerLclM: diag.mixedLayerLclM,
        effectiveCloudLimitM: diag.effectiveCloudLimitM,
        cuPotentialM: views.cuPotentialM,
        buoyancyShearRatio: views.buoyancyShearRatio,
        overdeveloped: views.overdeveloped,
        cloudCapped: views.cloudCapped,
        layerWind: {
          meanSpeedMps: views.blMeanWindSpeedMps, meanDirectionDeg: views.blMeanWindDirDeg,
          topSpeedMps: views.blTopWindSpeedMps, topDirectionDeg: views.blTopWindDirDeg, surfaceToTopShearMps: views.blWindShearMps,
        },
        stormLevel,
      } satisfies PublishedForecastHour;
    }),
  };
}
