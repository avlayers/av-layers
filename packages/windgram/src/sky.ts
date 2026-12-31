/**
 * Shared weather symbol taxonomy, physical classification, and CSS-themed vector shapes (`viewBox="-12 -12 24 24"`)
 * across `PointCard`, `HourLoupe`, `PointWindRibbon`, `LaunchPage`, and `Meteogram`.
 */
import { MELTING_LAYER, WEATHER_DISPLAY } from '@av/contracts/weather';
import { STORM_BOLT_RAIN_MM_H } from '@av/soaring/parameters';
import { ISA } from '@av/thermodynamics/constants';
import { CLOUD_SUPPORT_MASK, SKY_COVER_TIERS } from '@av/contracts/layers';
import { effectiveCloudHumidityPercent, saturationVaporPressureHpa, THERMODYNAMIC_CONSTANTS } from '@av/thermodynamics';

export const RAIN_MIN_MM = WEATHER_DISPLAY.rainMinMmH;
const LIGHT_RAIN_MAX_MM = 0.5;
const LIGHT_SNOW_MAX_MM = 1.0;
const HEAVY_MM = WEATHER_DISPLAY.heavyMmH;
const SLOT_PEAK_RAIN_MM = 1.0;
const SLOT_MASS_RAIN_MM = 1.5;

const CLEAR_PERCENT = 12;
const FAIR_PERCENT = 35;
const HIGH_MIN_PERCENT = 50;
const BROKEN_PERCENT = SKY_COVER_TIERS.broken;
const OVERCAST_PERCENT = SKY_COVER_TIERS.overcast;
const SHOWER_CONVECTIVE_MAX_PERCENT = 75;
export const HIGH_LOW_MAX_PERCENT = 25;
export const CHART_TOP_MARGIN_M = 50, LOW_CLOUD_TOP_AGL_M = 2000;
const RELATIVE_MID_FALLBACK_HPA = 380, DEFAULT_MID_TOP_HPA = 360;
const MID_REACH_AGL_M = 4500, MID_REACH_HPA = 450, HIGH_BASE_AGL_M = 7500;
const LOW_MOIST_RH_PERCENT = 72, MID_MOIST_RH_PERCENT = 78;
const HIGH_MID_MAX_PERCENT = 28;
// V1 symbol decisions from #1536. The fast paths use air temperature, before the wet-bulb solve.
const COLD_SNOW_C = -3, WARM_RAIN_C = 8, LOWLAND_RAIN_C = 6.5, LOWLAND_PRESSURE_HPA = 850;
const WET_BULB_STEPS = 10, MAX_VAPOUR_PRESSURE_SHARE = 0.5;
const WET_SLOT_DENOMINATOR = 3, MIXED_PHASE_SHARE = 0.2;
// Feed representative conditions back to the hourly classifier after aggregating a slot.
const SLOT_SNOW_C = -5, SLOT_SLEET_C = 1.5, SLOT_RAIN_C = 12;
const PARTIAL_SLOT_PERCENT = 40, OVERCAST_SLOT_PERCENT = 90;
const SNOW_C = 1, SLEET_C = 1.8, MIN_SURFACE_PRESSURE_HPA = 250;

const {
  waterDryAirMolarMassRatio: EPS,
  latentHeatVaporizationJkg: LV,
  dryAirHeatCapacityJkgK: CP,
} = THERMODYNAMIC_CONSTANTS;
const PSYCHRO_FACTOR = (LV * EPS) / CP;

export const SKY_LABELS = {
  clear: 'Clear sky',
  fair: 'Mostly clear',
  high: 'High clouds',
  partly: 'Partly cloudy',
  broken: 'Mostly cloudy',
  overcast: 'Overcast',
  drizzle: 'Light rain',
  'light-showers': 'Light rain showers',
  rain: 'Rain',
  showers: 'Rain showers',
  heavy: 'Heavy rain',
  sleet: 'Sleet',
  'light-snow': 'Light snow',
  'snow-showers': 'Snow showers',
  snow: 'Snow',
  'heavy-snow': 'Heavy snow',
  'dry-storm': 'Dry lightning',
  'thunder-showers': 'Thundershowers',
  storm: 'Thunderstorm',
  unknown: 'Weather unavailable',
} as const;

export type Sky = keyof typeof SKY_LABELS;

export interface SkyProfileLevel {
  readonly pressureHpa: number | null;
  readonly heightM: number | null;
  readonly temperatureC: number | null;
  readonly dewPointC?: number | null;
}

interface SkyCloudBands {
  readonly lowTop: number;
  readonly midTop: number;
  readonly ofSurface?: boolean;
}

export interface SkySampleInput {
  readonly storm: boolean;
  /** True only for confirmed `PRECIP_DRY_LIGHTNING` (`storm-level === 1`). */
  readonly dryLightning?: boolean;
  readonly rainMmHr: number | null;
  readonly tempC: number | null;
  readonly dewPointC?: number | null;
  readonly surfacePressureHpa?: number | null;
  readonly warmLayerAloft?: boolean;
  readonly showery?: boolean;
  readonly totalCover: number | null;
  readonly lowCover?: number | null;
  readonly midCover?: number | null;
  readonly highCover?: number | null;
  /** True when atmospheric profile & band checks confirm cloud is high cirrus only (`isProfileHighCloudOnly`). */
  readonly highCloudOnly?: boolean;
  /** True when corroborated low cloud or overdevelopment is present. */
  readonly lowOrOd?: boolean;
  /** True when storm or precipitation checks are incomplete on a dry hour. */
  readonly weatherUnknown?: boolean;
}

const fin = (v: number | null | undefined): number | null =>
  v != null && Number.isFinite(v) ? v : null;

/** Detect a melting layer above a cold surface or lower level. Missing dew point leaves moisture possible. */
export function hasWarmMeltingLayerAloft(
  levels: readonly SkyProfileLevel[] | null | undefined,
  surfaceTempC?: number | null,
  modelTerrainM?: number | null,
): boolean {
  if (!levels?.length) return false;
  const terrainM = fin(modelTerrainM), sfcCold = (fin(surfaceTempC) ?? 0) <= MELTING_LAYER.coldC, inclusive = terrainM === null && sfcCold;
  let floorM: number | null = terrainM !== null && sfcCold ? terrainM : null;
  for (const l of levels) {
    const z = fin(l.heightM), t = fin(l.temperatureC);
    if (z !== null && t !== null && (terrainM === null || z > terrainM) && (inclusive || t <= MELTING_LAYER.coldC) && (floorM === null || z < floorM)) floorM = z;
  }
  if (floorM !== null) {
    for (const l of levels) {
      const z = fin(l.heightM), t = fin(l.temperatureC);
      if (z !== null && t !== null && t > MELTING_LAYER.warmC && (inclusive ? z >= floorM : z > floorM) && z <= floorM + MELTING_LAYER.reachM) {
        const td = fin(l.dewPointC);
        if (td === null || effectiveCloudHumidityPercent(t, Math.min(t, td)) >= MELTING_LAYER.moistRhPercent) return true;
      }
    }
  }
  return false;
}

/**
 * Single-owner check for whether significant total cloud (`>= 50%`) resides above the soaring/mid domain
 * without convective Cu/OD, substantial low/mid fractions, or moist mixed-phase liquid/ice decks below.
 */
export function isProfileHighCloudOnly(input: {
  readonly totalCover: number | null;
  readonly lowCover?: number | null;
  readonly midCover?: number | null;
  readonly highCover?: number | null;
  readonly lowOrOd?: boolean;
  readonly cloudSupport?: number | null;
  readonly modelTerrainM?: number | null;
  readonly surfacePressureHpa?: number | null;
  readonly cloudBandTops?: SkyCloudBands | null;
  readonly chartTopM?: number;
  readonly levels?: readonly SkyProfileLevel[] | null;
}): boolean {
  const total = fin(input.totalCover), low = fin(input.lowCover), mid = fin(input.midCover), high = fin(input.highCover);
  if (input.lowOrOd || ((input.cloudSupport ?? 0) & CLOUD_SUPPORT_MASK) !== 0) return false;
  if (total === null || total < HIGH_MIN_PERCENT) return false;
  if (low !== null && low >= HIGH_LOW_MAX_PERCENT) return false;
  if (mid !== null && mid >= HIGH_MID_MAX_PERCENT) return false;
  if (high !== null) {
    if (high < HIGH_MIN_PERCENT) return false;
    if (low !== null && (mid !== null || input.chartTopM !== undefined)) return true;
  }
  const levels = input.levels;
  const boundedChart = input.chartTopM !== undefined && Number.isFinite(input.chartTopM);
  if (!levels || levels.length < (boundedChart ? 2 : 4)) return false;
  const groundM = fin(input.modelTerrainM) ?? 0;
  const psfc = fin(input.surfacePressureHpa);
  const tops = input.cloudBandTops;
  const midTopHpa = tops
    ? (tops.ofSurface ? (psfc && psfc > 0 ? tops.midTop * psfc : RELATIVE_MID_FALLBACK_HPA) : tops.midTop)
    : DEFAULT_MID_TOP_HPA;
  const lowCeilM = groundM + LOW_CLOUD_TOP_AGL_M;
  let checked = 0;
  let hasMidReach = boundedChart;
  for (const level of levels) {
    const z = fin(level.heightM), t = fin(level.temperatureC), td = fin(level.dewPointC), p = fin(level.pressureHpa);
    if (z === null || t === null || td === null) continue;
    if (boundedChart) {
      if (z > input.chartTopM! + CHART_TOP_MARGIN_M) continue;
    } else {
      if (z >= groundM + MID_REACH_AGL_M || (p !== null && p <= MID_REACH_HPA)) hasMidReach = true;
      const inHighBand = p !== null ? p < midTopHpa : z > groundM + HIGH_BASE_AGL_M;
      if (inHighBand) continue;
    }
    checked++;
    const rh = effectiveCloudHumidityPercent(t, Math.min(t, td));
    if (rh >= (low === null && z <= lowCeilM ? LOW_MOIST_RH_PERCENT : MID_MOIST_RH_PERCENT)) return false;
  }
  return hasMidReach && checked >= (boundedChart ? 1 : 3);
}

/** Isobaric psychrometric precipitation phase accounting for altitude pressure and warm-nose freezing rain. */
function precipPhase(
  tempC: number | null,
  dewPointC?: number | null,
  surfacePressureHpa?: number | null,
  warmLayerAloft?: boolean,
): 'rain' | 'sleet' | 'snow' {
  const t = fin(tempC);
  if (t === null) return 'rain';
  if (t <= COLD_SNOW_C) return warmLayerAloft ? 'sleet' : 'snow';
  const p = fin(surfacePressureHpa);
  const pHpa = p !== null && p > MIN_SURFACE_PRESSURE_HPA ? p : ISA.seaLevelHpa;
  if (t >= WARM_RAIN_C || (t >= LOWLAND_RAIN_C && pHpa >= LOWLAND_PRESSURE_HPA)) return 'rain';
  const tdRaw = fin(dewPointC);
  let raw: 'rain' | 'sleet' | 'snow';
  if (tdRaw === null) {
    raw = t <= SNOW_C ? 'snow' : t <= SLEET_C ? 'sleet' : 'rain';
  } else {
    const td = Math.min(t, tdRaw);
    const latentC = (tc: number) => {
      const es = Math.min(pHpa * MAX_VAPOUR_PRESSURE_SHARE, saturationVaporPressureHpa(tc));
      return (PSYCHRO_FACTOR * es) / (pHpa - es);
    };
    const target = t + latentC(td);
    let lo = td, hi = t;
    for (let i = 0; i < WET_BULB_STEPS; i++) {
      const mid = 0.5 * (lo + hi);
      if (mid + latentC(mid) <= target) lo = mid;
      else hi = mid;
    }
    const tw = 0.5 * (lo + hi);
    raw = tw <= WEATHER_DISPLAY.snowWetBulbC ? 'snow' : tw <= WEATHER_DISPLAY.sleetWetBulbC ? 'sleet' : 'rain';
  }
  return raw === 'snow' && warmLayerAloft ? 'sleet' : raw;
}

function isHighCloudSky(input: Pick<SkySampleInput, 'totalCover' | 'lowCover' | 'midCover' | 'highCover' | 'highCloudOnly' | 'lowOrOd'>): boolean {
  const total = fin(input.totalCover), low = fin(input.lowCover), mid = fin(input.midCover), high = fin(input.highCover);
  if (input.lowOrOd || total === null || total < HIGH_MIN_PERCENT) return false;
  if (low !== null && low >= HIGH_LOW_MAX_PERCENT) return false;
  if (mid !== null && mid >= HIGH_MID_MAX_PERCENT) return false;
  if (input.highCloudOnly !== undefined) return input.highCloudOnly;
  return high !== null && high >= HIGH_MIN_PERCENT && low !== null;
}

const isPartialCover = (cover: number | null, showery = false): boolean =>
  cover !== null && Number.isFinite(cover) && cover >= 0 &&
  cover < (showery ? SHOWER_CONVECTIVE_MAX_PERCENT : BROKEN_PERCENT);

const meanOf = (xs: readonly number[]): number | null =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

const cleanSample = (s: SkySampleInput): SkySampleInput => ({
  ...s,
  rainMmHr: fin(s.rainMmHr),
  tempC: fin(s.tempC),
  dewPointC: fin(s.dewPointC),
  surfacePressureHpa: fin(s.surfacePressureHpa),
  totalCover: fin(s.totalCover),
  lowCover: fin(s.lowCover),
  midCover: fin(s.midCover),
  highCover: fin(s.highCover),
});

/** Classifies a single forecast hour into a `Sky` symbol id. */
export function classifySky(rawInput: SkySampleInput): Sky {
  const input = cleanSample(rawInput);
  const { storm, dryLightning, rainMmHr: rain, tempC, dewPointC, surfacePressureHpa, warmLayerAloft, showery, totalCover, lowOrOd, weatherUnknown } = input;
  const partial = isPartialCover(totalCover, Boolean(showery));

  if (storm) {
    if (dryLightning && rain !== null && rain < STORM_BOLT_RAIN_MM_H) return 'dry-storm';
    return rain !== null && rain >= RAIN_MIN_MM && partial && rain < HEAVY_MM ? 'thunder-showers' : 'storm';
  }
  if (rain === null) return 'unknown';
  if (rain >= RAIN_MIN_MM) {
    const phase = precipPhase(tempC, dewPointC, surfacePressureHpa, warmLayerAloft);
    if (phase === 'snow') {
      return rain >= HEAVY_MM ? 'heavy-snow' : rain < LIGHT_RAIN_MAX_MM ? 'light-snow' : partial ? 'snow-showers' : rain < LIGHT_SNOW_MAX_MM ? 'light-snow' : 'snow';
    }
    if (phase === 'sleet') return 'sleet';
    return rain >= HEAVY_MM ? 'heavy' : rain < LIGHT_RAIN_MAX_MM ? (partial ? 'light-showers' : 'drizzle') : (partial ? 'showers' : 'rain');
  }
  if (weatherUnknown || totalCover === null) return 'unknown';
  if (totalCover < CLEAR_PERCENT) return 'clear';
  if (isHighCloudSky(input)) return 'high';
  if (totalCover < FAIR_PERCENT) return lowOrOd ? 'partly' : 'fair';
  return totalCover < BROKEN_PERCENT ? 'partly' : totalCover < OVERCAST_PERCENT ? 'broken' : 'overcast';
}

/** Aggregates a 1..24 h Meteogram slot into one representative `Sky` symbol (null when no cloud/rain data exist). */
export function classifySlotSky(samples: readonly (SkySampleInput | null)[]): Sky | null {
  const loaded = samples.flatMap(s => (s === null ? [] : [cleanSample(s)]));
  if (loaded.some(s => s.storm)) {
    const storms = loaded.filter(s => s.storm);
    if (storms.some(s => s.rainMmHr === null)) return 'storm';
    const slotWet = loaded.filter(s => (s.rainMmHr ?? 0) >= RAIN_MIN_MM);
    if (
      loaded.length === samples.length &&
      !loaded.some(s => s.rainMmHr === null) &&
      storms.every(s => s.dryLightning && (s.rainMmHr ?? 0) < STORM_BOLT_RAIN_MM_H) &&
      !slotWet.some(s => !s.storm || (s.rainMmHr ?? 0) >= STORM_BOLT_RAIN_MM_H)
    ) {
      return 'dry-storm';
    }
    const wetStorms = storms.filter(s => (s.rainMmHr ?? 0) >= RAIN_MIN_MM);
    const rainPool = wetStorms.length ? wetStorms : slotWet;
    if (!rainPool.length) return 'storm';
    const meanRain = meanOf(rainPool.map(s => s.rainMmHr!))!;
    const slotCover = meanOf(loaded.flatMap(s => s.totalCover ?? []));
    const intermittent = rainPool.length < loaded.length && slotCover !== null && slotCover < OVERCAST_PERCENT;
    return meanRain < HEAVY_MM && (isPartialCover(slotCover, true) || intermittent) ? 'thunder-showers' : 'storm';
  }
  if (!loaded.length) return null;
  const wet = loaded.filter(s => (s.rainMmHr ?? 0) >= RAIN_MIN_MM);
  const covers = loaded.flatMap(s => s.totalCover ?? []);
  const meanCover = meanOf(covers);
  const totalMass = wet.reduce((a, s) => a + s.rainMmHr!, 0);
  if (wet.length && (wet.length * WET_SLOT_DENOMINATOR >= loaded.length || totalMass >= SLOT_MASS_RAIN_MM || wet.some(s => s.rainMmHr! >= SLOT_PEAK_RAIN_MM))) {
    const intermittent = wet.length < loaded.length && meanCover !== null && meanCover < OVERCAST_PERCENT;
    const showery = wet.some(s => s.showery) || intermittent;
    const partial = isPartialCover(meanCover, showery) || intermittent;
    let snowMass = 0, sleetMass = 0;
    for (const s of wet) {
      const m = s.rainMmHr!;
      const ph = precipPhase(s.tempC, s.dewPointC, s.surfacePressureHpa, s.warmLayerAloft);
      if (ph === 'snow') snowMass += m;
      else if (ph === 'sleet') sleetMass += m;
    }
    const tempC = snowMass > 0.5 * totalMass
      ? SLOT_SNOW_C
      : (snowMass + sleetMass > 0.5 * totalMass || (snowMass >= MIXED_PHASE_SHARE * totalMass && totalMass - snowMass >= MIXED_PHASE_SHARE * totalMass))
        ? SLOT_SLEET_C
        : SLOT_RAIN_C;
    return classifySky({ storm: false, rainMmHr: totalMass / wet.length, tempC, showery, totalCover: partial ? PARTIAL_SLOT_PERCENT : OVERCAST_SLOT_PERCENT });
  }
  if (loaded.length !== samples.length || loaded.some(s => s.weatherUnknown || s.rainMmHr === null)) return 'unknown';
  if (!covers.length) return null;
  if (covers.length !== loaded.length) return 'unknown';
  const lowOrOd = loaded.some(s => s.lowOrOd);
  const highCloudOnly =
    !lowOrOd &&
    loaded.filter(isHighCloudSky).length * 2 >= loaded.length &&
    !loaded.some(s =>
      (s.lowCover != null && s.lowCover >= HIGH_LOW_MAX_PERCENT) ||
      (s.midCover != null && s.midCover >= HIGH_MID_MAX_PERCENT) ||
      (!isHighCloudSky(s) && (s.totalCover ?? 0) >= BROKEN_PERCENT),
    );
  return classifySky({ storm: false, rainMmHr: 0, tempC: null, totalCover: meanCover, lowOrOd, highCloudOnly });
}

export type SkyShape = readonly [
  tag: 'circle' | 'g' | 'path',
  attrs: Readonly<Record<string, string>>,
  children?: readonly SkyShape[],
];

const CLOUD_MAIN = 'M-6.4 4h11.8a3.6 3.6 0 0 0 .4-7.18A5.1 5.1 0 0 0-3.8-4.3 4.4 4.4 0 0 0-6.4 4Z';
const CLOUD_PUFF = 'M-1.8 7.6h10.2a2.6 2.6 0 0 0 .3-5.18 3.7 3.7 0 0 0-7-.62A2.8 2.8 0 0 0-1.8 7.6Z';
const SUN_RAYS = 'M0-6.5V-9.2M0 6.5V9.2M6.5 0H9.2M-6.5 0H-9.2M4.6 4.6L6.5 6.5M-4.6-4.6L-6.5-6.5M4.6-4.6L6.5-6.5M-4.6 4.6L-6.5 6.5';
const MOON_CRESCENT = 'M1.5-6.5A6.7 6.7 0 1 0 6.8 3.1A5.4 5.4 0 0 1 1.5-6.5Z';
const CIRRUS_WISPS = 'M-.5-4.8h8.2c1.6 0 2.6-.7 3.1-1.8M-7.2 1.8H6.8c1.8 0 2.8-.8 3.4-2M-3.2 6.2H8.4';

const C_SUN = 'var(--sky-h,var(--av-warn,#fbbf24))';
const C_WARM = 'var(--sky-s,var(--av-text-warn,#b45309))';
const C_MOON = 'var(--sky-f,#dbeafe)';
const C_MOON_E = 'var(--sky-s,var(--av-focus,#4f46e5))';
const C_HALO = 'var(--sky-bg,var(--av-surface-subtle,#fff))';
const C_INK = 'var(--sky-s,var(--av-text-muted,#475569))';
const C_CLD = 'var(--sky-f,#fff)';
const C_CLD_M = 'var(--sky-f,#dbe4ef)';
const C_CLD_B = 'var(--sky-f,#cbd5e1)';
const C_EDGE = 'var(--sky-s,var(--av-text-muted,#475569))';
const C_STM = 'var(--sky-f,#64748b)';
const C_STM_B = 'var(--sky-f,#475569)';
const C_STM_E = 'var(--sky-s,var(--av-text-soft,#334155))';
const C_RAIN = 'var(--sky-h,var(--av-link,#0369a1))';
const C_SNOW = 'var(--sky-h,var(--sky-snow,var(--av-link,#0369a1)))';
const C_BOLT = 'var(--sky-h,var(--av-warn,#fbbf24))';
const C_BOLT_E = 'var(--sky-s,#92400e)';

const pathNode = (d: string, stroke: string, width: string, fill?: string, transform?: string, extra?: Record<string, string>): SkyShape => [
  'path',
  { d, ...(fill ? { fill } : {}), stroke, 'stroke-width': width, ...(transform ? { transform } : {}), ...extra },
];

const crystalD = (cx: number, cy: number, r: number): string => {
  const hx = +(r * 0.5).toFixed(2), hy = +(r * 0.87).toFixed(2);
  return `M${+(cx - r).toFixed(2)} ${cy}H${+(cx + r).toFixed(2)}M${+(cx - hx).toFixed(2)} ${+(cy - hy).toFixed(2)}L${+(cx + hx).toFixed(2)} ${+(cy + hy).toFixed(2)}M${+(cx - hx).toFixed(2)} ${+(cy + hy).toFixed(2)}L${+(cx + hx).toFixed(2)} ${+(cy - hy).toFixed(2)}`;
};

const tf = (x: number, y: number, s?: number): string => `translate(${x} ${y})${s ? ` scale(${s})` : ''}`;

/** Composable CSS-themed vector shapes in `viewBox="-12 -12 24 24"` (expects outer `fill="none" stroke-linecap="round" stroke-linejoin="round"`). */
export function skySymbolShapes(sky: Sky, night: boolean): readonly SkyShape[] {
  const orb = (dayTf?: string, star = false, nightTf?: string): SkyShape => {
    const tr = night ? (nightTf ? `${nightTf} rotate(48)` : dayTf) : dayTf;
    const wrap: Record<string, string> = tr ? { transform: tr } : {};
    if (night) {
      const crescent = pathNode(MOON_CRESCENT, C_MOON_E, '1.3', C_MOON, undefined, { class: 'wg-mg-moon' });
      return !star ? (tr ? ['g', wrap, [crescent]] : crescent) : ['g', wrap, [crescent, pathNode('M5.6-6.8V-3.4M3.9-5.1H7.3', C_MOON_E, '1.3')]];
    }
    return ['g', { class: 'wg-mg-sun', ...wrap }, [
      ['circle', { cx: '0', cy: '0', r: '4.5', fill: C_SUN, stroke: C_WARM, 'stroke-width': '1.3' }],
      pathNode(SUN_RAYS, C_WARM, '1.55'),
    ]];
  };
  const cld = (tone: 0 | 1 | 2, transform?: string, d = CLOUD_MAIN): SkyShape =>
    pathNode(d, tone === 2 ? C_STM_E : C_EDGE, '1.35', tone === 2 ? C_STM : tone ? C_CLD_M : C_CLD, transform);
  const deck = (dark: boolean, dx: number, dy: number, s = 0.8): SkyShape =>
    pathNode(CLOUD_MAIN, dark ? C_STM_E : C_EDGE, '1.35', dark ? C_STM_B : C_CLD_B, tf(dx, dy, s));
  const rain = (d: string, w = '2.05'): SkyShape => pathNode(d, C_RAIN, w);
  const snow = (d: string, w = '1.1'): SkyShape => pathNode(d, C_SNOW, w);
  const zap = (dx = 0): SkyShape =>
    pathNode(`M${+(0.8 + dx).toFixed(1)} 1.4L${+(-2.6 + dx).toFixed(1)} 6.3H${+(0.2 + dx).toFixed(1)}L${+(-1.4 + dx).toFixed(1)} 10.7L${+(3.6 + dx).toFixed(1)} 4.8H${+(0.6 + dx).toFixed(1)}L${+(2.2 + dx).toFixed(1)} 1.4Z`, C_BOLT_E, '0.8', C_BOLT);
  const peek = orb(tf(-4.9, -5, 0.64), false, tf(-5.6, -5.6, 0.68));
  const shwPos = tf(1.2, -1.4), midPos = tf(-0.5, -1.8), stmPos = tf(-0.5, -1.9);

  switch (sky) {
    case 'unknown': return [pathNode('M-4.5 0H4.5', C_INK, '1.7')];
    case 'clear': return [orb(undefined, true)];
    case 'fair': return [orb(tf(-2.4, -2.2, 0.82), false, tf(-2.8, -2.6, 0.82)), cld(0, undefined, CLOUD_PUFF)];
    case 'high': return [orb(tf(-2, -1.4, 0.82)), pathNode(CIRRUS_WISPS, C_HALO, '3.1', undefined, undefined, { opacity: '0.78' }), pathNode(CIRRUS_WISPS, C_INK, '1.55')];
    case 'partly': return [orb(tf(-4.1, -3.8, 0.7), false, tf(-4.7, -4.3, 0.72)), cld(0, tf(1.2, 3.2))];
    case 'broken': return [orb(tf(-4.8, -4.7, 0.62), false, tf(-5.6, -5.4, 0.66)), deck(false, 2.9, 0.4, 0.78), cld(0, tf(0.5, 2.9))];
    case 'overcast': return [deck(false, 2.6, -0.5, 0.84), cld(1, tf(-0.7, 2.2))];
    case 'drizzle': return [cld(0, tf(0, -1.8)), rain('M0.8 4.8L-0.7 8.9', '1.95')];
    case 'light-showers': return [peek, cld(0, shwPos), rain('M1.6 5.1L0.1 9.1', '1.95')];
    case 'rain': return [deck(false, 2.5, -4.1), cld(1, midPos), rain('M-2 4.8L-3.6 9.2M3.2 4.8L1.6 9.2')];
    case 'showers': return [peek, cld(1, shwPos), rain('M-0.9 5.1L-2.5 9.3M4.1 5.1L2.5 9.3')];
    case 'heavy': return [deck(true, 2.5, -4.2, 0.82), cld(2, stmPos), rain('M-4.6 4.6L-6.4 9.5M0.5 4.6L-1.3 9.5M5.6 4.6L3.8 9.5', '2.2')];
    case 'sleet': return [deck(false, 2.4, -4.1), cld(1, midPos), rain('M-2.4 4.8L-4 9.3'), snow(crystalD(3.1, 7.2, 2.45), '1.15')];
    case 'light-snow': return [cld(0, tf(0, -1.8)), snow(crystalD(0.2, 7.2, 2.7), '1.15')];
    case 'snow-showers': return [peek, cld(0, shwPos), snow(`${crystalD(-1.5, 7.2, 2.3)}${crystalD(4.2, 7.6, 2.3)}`, '1.1')];
    case 'snow': return [deck(false, 2.5, -4.1), cld(1, midPos), snow(`${crystalD(-3.3, 7, 2.4)}${crystalD(3.3, 7.6, 2.4)}`, '1.1')];
    case 'heavy-snow': return [deck(true, 2.5, -4.2, 0.82), cld(2, stmPos), snow(`${crystalD(-5.4, 6.6, 2.1)}${crystalD(0, 8.7, 2.1)}${crystalD(5.4, 6.6, 2.1)}`, '1.05')];
    case 'dry-storm': return [deck(true, 2.5, -4.1), cld(2, tf(-0.4, -1.8)), zap(0.2)];
    case 'thunder-showers': return [peek, cld(2, shwPos), rain('M5.5 5L4 9.1', '1.95'), zap(-0.6)];
    case 'storm': return [deck(true, 2.5, -4.2, 0.82), cld(2, stmPos), rain('M-5.2 4.7L-6.7 8.9M5.7 4.7L4.2 8.9', '1.95'), zap(-0.1)];
  }
}

const renderShape = ([tag, attrs, children]: SkyShape): string => {
  const a = Object.entries(attrs).map(([k, v]) => ` ${k}="${v}"`).join('');
  return children ? `<${tag}${a}>${children.map(renderShape).join('')}</${tag}>` : `<${tag}${a}/>`;
};

/** Serialized SVG inner shapes for `sky` in `viewBox="-12 -12 24 24"`. */
export function skySymbolMarkup(sky: Sky, night: boolean): string {
  return skySymbolShapes(sky, night).map(renderShape).join('');
}
