/**
 * Shared weather symbol taxonomy, physical classification, and vector shapes (`viewBox="-12 -12 24 24"`)
 * across `PointCard`, `HourLoupe`, `PointWindRibbon`, `LaunchPage`, and `Meteogram`.
 */

export const RAIN_MIN_MM = 0.1;
const LIGHT_RAIN_MAX_MM = 0.5;
const HEAVY_MM = 2.5;
const LIGHT_SNOW_MAX_MM = 1.0;

/** Dry-sky cover thresholds (%), aligned with `PALETTES.cloud` and `SKY_COVER_TIERS` (65% broken, 85% overcast). */
const CLEAR_PERCENT = 12;
const FAIR_PERCENT = 35;
const BROKEN_PERCENT = 65;
const OVERCAST_PERCENT = 85;
const SHOWER_MAX_PERCENT = 75;
const SNOW_C = 1;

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
  'dry-storm': 'Dry thunderstorm',
  'thunder-showers': 'Thundershowers',
  storm: 'Thunderstorm',
  unknown: 'Weather unavailable',
} as const;

export type Sky = keyof typeof SKY_LABELS;
export type WeatherLabel = (typeof SKY_LABELS)[Sky];

export interface SkySampleInput {
  readonly storm: boolean;
  readonly rainMmHr: number | null;
  readonly tempC: number | null;
  readonly dewPointC?: number | null;
  readonly totalCover: number | null;
  readonly lowCover?: number | null;
  readonly midCover?: number | null;
  readonly highCover?: number | null;
  /** True when atmospheric profile & band checks confirm cloud is high cirrus only (`highCloudOnly`). */
  readonly highCloudOnly?: boolean;
  /** True when corroborated low cloud or overdevelopment is present. */
  readonly lowOrOd?: boolean;
  /** True when storm or precipitation checks are incomplete on a dry hour. */
  readonly weatherUnknown?: boolean;
}

/** Surface precipitation phase from temperature and optional Stull (2011) wet-bulb evaporative cooling. */
function precipPhase(tempC: number | null, dewPointC?: number | null): 'rain' | 'sleet' | 'snow' {
  if (tempC === null || !Number.isFinite(tempC)) return 'rain';
  if (dewPointC == null || !Number.isFinite(dewPointC)) {
    return tempC <= SNOW_C ? 'snow' : tempC <= 1.8 ? 'sleet' : 'rain';
  }
  const td = Math.min(tempC, dewPointC);
  const rh = Math.max(5, Math.min(100, 100 * Math.exp((17.67 * td) / (td + 243.5) - (17.67 * tempC) / (tempC + 243.5))));
  const tw =
    tempC * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(tempC + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * rh ** 1.5 * Math.atan(0.023101 * rh) -
    4.686035;
  return tw <= 0.4 ? 'snow' : tw <= 1.5 ? 'sleet' : 'rain';
}

/** True when significant total cloud sits strictly in the upper troposphere with minimal low/mid cloud. */
function isHighCloudSky(input: Pick<SkySampleInput, 'totalCover' | 'lowCover' | 'midCover' | 'highCover' | 'highCloudOnly' | 'lowOrOd'>): boolean {
  const { totalCover, lowCover, midCover, highCover, highCloudOnly, lowOrOd } = input;
  if (lowOrOd || totalCover === null || totalCover < FAIR_PERCENT) return false;
  if (midCover != null && Number.isFinite(midCover) && midCover >= 28) return false;
  if (highCloudOnly) return true;
  return (
    highCover != null && Number.isFinite(highCover) && highCover >= FAIR_PERCENT &&
    lowCover != null && Number.isFinite(lowCover) && lowCover < 22
  );
}

const isPartialCover = (cover: number | null): boolean =>
  cover !== null && Number.isFinite(cover) && cover >= 10 && cover < SHOWER_MAX_PERCENT;

const meanOf = (xs: readonly number[]): number | null =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

/** Classifies a single forecast hour into a `Sky` symbol id. */
export function classifySky(input: SkySampleInput): Sky {
  const { storm, rainMmHr, tempC, dewPointC, totalCover, weatherUnknown } = input;
  const rain = rainMmHr !== null && Number.isFinite(rainMmHr) ? rainMmHr : null;
  const partial = isPartialCover(totalCover);

  if (storm) {
    if (rain !== null && rain < RAIN_MIN_MM) return 'dry-storm';
    return rain !== null && partial && rain < HEAVY_MM ? 'thunder-showers' : 'storm';
  }
  if (rain === null) return 'unknown';
  if (rain >= RAIN_MIN_MM) {
    const phase = precipPhase(tempC, dewPointC);
    if (phase === 'snow') {
      return rain >= HEAVY_MM ? 'heavy-snow' : partial ? 'snow-showers' : rain < LIGHT_SNOW_MAX_MM ? 'light-snow' : 'snow';
    }
    if (phase === 'sleet') return 'sleet';
    return rain >= HEAVY_MM ? 'heavy' : rain < LIGHT_RAIN_MAX_MM ? (partial ? 'light-showers' : 'drizzle') : (partial ? 'showers' : 'rain');
  }
  if (weatherUnknown || totalCover === null || !Number.isFinite(totalCover)) return 'unknown';
  if (totalCover < CLEAR_PERCENT) return 'clear';
  if (isHighCloudSky(input)) return 'high';
  return totalCover < FAIR_PERCENT ? 'fair' : totalCover < BROKEN_PERCENT ? 'partly' : totalCover < OVERCAST_PERCENT ? 'broken' : 'overcast';
}

/** Aggregates a 1..24 h Meteogram slot into one representative `Sky` symbol (null when no cloud/rain data exist). */
export function classifySlotSky(samples: readonly (SkySampleInput | null)[]): Sky | null {
  const loaded = samples.filter((s): s is SkySampleInput => s !== null);
  if (loaded.some(s => s.storm)) {
    const storms = loaded.filter(s => s.storm);
    if (storms.some(s => s.rainMmHr === null)) return 'storm';
    const wetStorms = storms.filter(s => (s.rainMmHr ?? 0) >= RAIN_MIN_MM);
    if (!wetStorms.length) return loaded.length === samples.length ? 'dry-storm' : 'storm';
    return classifySky({
      storm: true,
      rainMmHr: meanOf(wetStorms.map(s => s.rainMmHr ?? 0)),
      tempC: null,
      totalCover: meanOf(wetStorms.flatMap(s => s.totalCover ?? [])),
    });
  }
  if (!loaded.length) return null;
  const wet = loaded.filter(s => (s.rainMmHr ?? 0) >= RAIN_MIN_MM);
  const covers = loaded.flatMap(s => s.totalCover ?? []);
  const meanCover = meanOf(covers);
  if (wet.length && wet.length * 3 >= loaded.length) {
    const partial = isPartialCover(meanCover) || (wet.length < loaded.length && meanCover !== null && meanCover < OVERCAST_PERCENT);
    const phases = wet.map(s => precipPhase(s.tempC, s.dewPointC));
    const snowCount = phases.filter(p => p === 'snow').length;
    const sleetCount = phases.filter(p => p === 'sleet').length;
    const tempC = snowCount * 2 > wet.length ? -5 : ((snowCount + sleetCount) * 2 > wet.length || (snowCount > 0 && snowCount < wet.length)) ? 1.5 : 10;
    return classifySky({ storm: false, rainMmHr: meanOf(wet.map(s => s.rainMmHr!)), tempC, totalCover: partial ? 40 : 90 });
  }
  if (loaded.length !== samples.length || loaded.some(s => s.weatherUnknown || s.rainMmHr === null)) return 'unknown';
  if (!covers.length) return null;
  if (covers.length !== loaded.length) return 'unknown';
  return classifySky({
    storm: false,
    rainMmHr: 0,
    tempC: null,
    totalCover: meanCover,
    highCloudOnly: loaded.filter(isHighCloudSky).length * 2 >= loaded.length && !loaded.some(s => s.lowOrOd),
  });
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

const LIGHT_PAL = ['#fbbf24', '#d97706', '#f59e0b', '#c7d2fe', '#6366f1', '#818cf8', '#fff', '#64748b', '#fff', '#e2e8f0', '#64748b', '#cbd5e1', '#94a3b8', '#64748b', '#475569', '#0284c7', '#0369a1', '#fbbf24', '#b45309', '#64748b'] as const;
const DARK_PAL = ['#facc15', '#d97706', '#fbbf24', '#dbeafe', '#93c5fd', '#93c5fd', '#111b27', '#cbd5e1', '#f1f5f9', '#cbd5e1', '#64748b', '#94a3b8', '#64748b', '#475569', '#334155', '#38bdf8', '#bae6fd', '#facc15', '#b45309', '#94a3b8'] as const;

const pathNode = (d: string, stroke: string, width: string, fill?: string, transform?: string, extra?: Record<string, string>): SkyShape => [
  'path',
  { d, ...(fill ? { fill } : {}), stroke, 'stroke-width': width, ...(transform ? { transform } : {}), ...extra },
];

const crystalD = (cx: number, cy: number, r: number): string => {
  const hx = +(r * 0.5).toFixed(2), hy = +(r * 0.87).toFixed(2);
  return `M${+(cx - r).toFixed(2)} ${cy}H${+(cx + r).toFixed(2)}M${+(cx - hx).toFixed(2)} ${+(cy - hy).toFixed(2)}L${+(cx + hx).toFixed(2)} ${+(cy + hy).toFixed(2)}M${+(cx - hx).toFixed(2)} ${+(cy + hy).toFixed(2)}L${+(cx + hx).toFixed(2)} ${+(cy - hy).toFixed(2)}`;
};

const tf = (x: number, y: number, s?: number): string => `translate(${x} ${y})${s ? ` scale(${s})` : ''}`;

/** Composable vector shapes in `viewBox="-12 -12 24 24"` (expects outer `fill="none" stroke-linecap="round" stroke-linejoin="round"`). */
export function skySymbolShapes(sky: Sky, night: boolean, darkSurface = false): readonly SkyShape[] {
  const [sun, sunEdge, sunRay, moon, moonEdge, moonStar, halo, cirrus, cloud, cloudMid, cloudEdge, cloudBack, stormFill, stormBack, stormEdge, rainCol, snowCol, bolt, boltEdge, unk] =
    darkSurface ? DARK_PAL : LIGHT_PAL;

  const orb = (transform?: string, star = false, tiltMoon = false): SkyShape => {
    const tr = night && tiltMoon && transform ? `${transform} rotate(48)` : transform;
    const wrap: Record<string, string> = tr ? { transform: tr } : {};
    if (night) {
      const crescent = pathNode(MOON_CRESCENT, moonEdge, '1.25', moon, undefined, { class: 'wg-mg-moon' });
      return !star ? (tr ? ['g', wrap, [crescent]] : crescent) : ['g', wrap, [crescent, pathNode('M5.6-6.8V-3.4M3.9-5.1H7.3', moonStar, '1.25')]];
    }
    return ['g', { class: 'wg-mg-sun', ...wrap }, [
      ['circle', { cx: '0', cy: '0', r: '4.5', fill: sun, stroke: sunEdge, 'stroke-width': '1.3' }],
      pathNode(SUN_RAYS, sunRay, '1.55'),
    ]];
  };
  const cld = (tone: 0 | 1 | 2, transform?: string, d = CLOUD_MAIN): SkyShape =>
    pathNode(d, tone === 2 ? stormEdge : cloudEdge, '1.35', tone === 2 ? stormFill : tone ? cloudMid : cloud, transform);
  const deck = (dark: boolean, dx: number, dy: number, s = 0.8): SkyShape =>
    pathNode(CLOUD_MAIN, dark ? stormEdge : cloudEdge, '1.35', dark ? stormBack : cloudBack, tf(dx, dy, s));
  const rain = (d: string, w = '2.05'): SkyShape => pathNode(d, rainCol, w);
  const snow = (d: string, w = '1.35'): SkyShape => pathNode(d, snowCol, w);
  const zap = (dx = 0): SkyShape =>
    pathNode(`M${+(0.8 + dx).toFixed(1)} 1.4L${+(-2.6 + dx).toFixed(1)} 6.3H${+(0.2 + dx).toFixed(1)}L${+(-1.4 + dx).toFixed(1)} 10.7L${+(3.6 + dx).toFixed(1)} 4.8H${+(0.6 + dx).toFixed(1)}L${+(2.2 + dx).toFixed(1)} 1.4Z`, boltEdge, '0.75', bolt);
  const peek = orb(tf(-4.9, -5, 0.64), false, true);
  const shwPos = tf(1.2, -1.4), midPos = tf(-0.5, -1.8), stmPos = tf(-0.5, -1.9);

  switch (sky) {
    case 'unknown': return [pathNode('M-4.5 0H4.5', unk, '1.6')];
    case 'clear': return [orb(undefined, true)];
    case 'fair': return [orb(tf(-2.4, -2.2, 0.82), false, true), cld(0, undefined, CLOUD_PUFF)];
    case 'high': return [orb(tf(-2, -1.4, 0.82)), pathNode(CIRRUS_WISPS, halo, '3.1', undefined, undefined, { opacity: '0.75' }), pathNode(CIRRUS_WISPS, cirrus, '1.5')];
    case 'partly': return [orb(tf(-4.1, -3.8, 0.7), false, true), cld(0, tf(1.2, 3.2))];
    case 'broken': return [orb(tf(-4.8, -4.7, 0.62), false, true), deck(false, 2.9, 0.4, 0.78), cld(0, tf(0.5, 2.9))];
    case 'overcast': return [deck(false, 2.6, -0.5, 0.84), cld(1, tf(-0.7, 2.2))];
    case 'drizzle': return [cld(0, tf(0, -1.8)), rain('M0.8 4.8L-0.7 8.9', '1.95')];
    case 'light-showers': return [peek, cld(0, shwPos), rain('M1.6 5.1L0.1 9.1', '1.95')];
    case 'rain': return [deck(false, 2.5, -4.1), cld(1, midPos), rain('M-2 4.8L-3.6 9.2M3.2 4.8L1.6 9.2')];
    case 'showers': return [peek, cld(1, shwPos), rain('M-0.9 5.1L-2.5 9.3M4.1 5.1L2.5 9.3')];
    case 'heavy': return [deck(true, 2.5, -4.2, 0.82), cld(2, stmPos), rain('M-4.6 4.6L-6.4 9.5M0.5 4.6L-1.3 9.5M5.6 4.6L3.8 9.5', '2.2')];
    case 'sleet': return [deck(false, 2.4, -4.1), cld(1, midPos), rain('M-2.4 4.8L-4 9.3'), snow(crystalD(3, 7.2, 2.3))];
    case 'light-snow': return [cld(0, tf(0, -1.8)), snow(crystalD(0.2, 7.1, 2.55), '1.4')];
    case 'snow-showers': return [peek, cld(0, shwPos), snow(`${crystalD(-1.3, 7.2, 2.15)}${crystalD(4, 7.6, 2.15)}`, '1.3')];
    case 'snow': return [deck(false, 2.5, -4.1), cld(1, midPos), snow(`${crystalD(-3.1, 6.9, 2.25)}${crystalD(3.1, 7.5, 2.25)}`)];
    case 'heavy-snow': return [deck(true, 2.5, -4.2, 0.82), cld(2, stmPos), snow(`${crystalD(-4.9, 6.5, 1.95)}${crystalD(0.1, 8.5, 1.95)}${crystalD(5.1, 6.5, 1.95)}`, '1.3')];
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
export function skySymbolMarkup(sky: Sky, night: boolean, darkSurface = false): string {
  return skySymbolShapes(sky, night, darkSurface).map(renderShape).join('');
}
