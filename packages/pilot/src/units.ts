/** Numbers in the units of the pilot. Every quantity has its own unit. */
import {
  compassPoint,
  FAHRENHEIT_PER_CELSIUS,
  FREEZING_F,
  METRES_PER_MILE as MILE,
  WIND_ROUNDING_EPSILON
} from '@av/contracts/units';
import { FOOT, KMH } from '@av/air/math';

/** The units to choose from for each quantity: those of v1, so no knots. */
export const UNITS = {
  height: ['m', 'ft'],
  distance: ['km', 'mi'],
  wind: ['km/h', 'mph', 'm/s'],
  climb: ['m/s', 'ft/min'],
  temp: ['°C', '°F']
} as const;
export type Units = { readonly [Quantity in keyof typeof UNITS]: (typeof UNITS)[Quantity][number] };
export const METRIC: Units = { height: 'm', distance: 'km', wind: 'km/h', climb: 'm/s', temp: '°C' };
export const IMPERIAL: Units = { height: 'ft', distance: 'mi', wind: 'mph', climb: 'ft/min', temp: '°F' };

export const FT = 1 / FOOT;
export { MILE };
/** v2 dials and verdicts use the same six-decimal conversion introduced in #1542. */
const DIAL_MPH_PER_MPS = 2.236936;
export const PER_MS: Record<Units['wind'], number> = { 'km/h': KMH, mph: DIAL_MPH_PER_MPS, 'm/s': 1 };
export const CLIMB_PER_MS: Record<Units['climb'], number> = { 'm/s': 1, 'ft/min': FT * 60 };
export const DEGREES: Record<Units['temp'], { readonly factor: number; readonly offset: number }> = {
  '°C': { factor: 1, offset: 0 },
  '°F': { factor: FAHRENHEIT_PER_CELSIUS, offset: FREEZING_F }
};
/** Displayed steps, in the units: of 1 or more, or of 0.1. */
const WIND_STEP: Record<Units['wind'], number> = { 'km/h': 1, mph: 1, 'm/s': 0.1 };
const CLIMB_STEP: Record<Units['climb'], number> = { 'm/s': 0.1, 'ft/min': 10 };
/** The same for a forecast several days ahead. */
const ROUGH_WIND_STEP: Record<Units['wind'], number> = { 'km/h': 5, mph: 5, 'm/s': 1 };
const ROUGH_CLIMB_STEP: Record<Units['climb'], number> = { 'm/s': 1, 'ft/min': 100 };
const ROUGH_HEIGHT_STEP: Record<Units['height'], number> = { m: 250, ft: 1000 };
/** Half a feather of a wind barb, in the units. */
const HALF_FEATHER: Record<Units['wind'], number> = { 'km/h': 10, mph: 5, 'm/s': 2.5 };
/** Distances between round heights on an axis, in the units. */
const TICKS: Record<Units['height'], readonly number[]> = { m: [500, 1000, 2000], ft: [1000, 2000, 5000] };
/** Round heights above a tow field, denser near the ground. */
const LOW_HEIGHTS: Record<Units['height'], readonly number[]> = {
  m: [100, 300, 500, 1000, 2000],
  ft: [300, 1000, 1500, 3000, 6000]
};
/** A rate of rain as displayed, with one decimal, mm/h. */
export const shownRain = (rate: number): number => Math.round(rate * 10) / 10;
/** Displayed steps of a visibility below a distance, km or miles. */
const SIGHT_STEPS = [
  { below: 2, step: 0.1 },
  { below: 5, step: 0.5 },
  { below: 10, step: 1 }
] as const;
/** With a comma from 10,000 up, in every language. Unlimited airspace has no number. */
export function whole(value: number): string {
  if (!Number.isFinite(value)) return '∞';
  const digits = String(Math.round(value));
  return Math.abs(value) < 9999.5 ? digits : digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
/** Without the comma, for a scale. */
export const compact = (text: string): string => text.replaceAll(',', '');
/** With its sign, unless it is rounded to zero. The minus has the width of the plus. */
export function signed(value: number, format: (value: number) => string): string {
  const text = format(Math.abs(value));
  if (!/[1-9]/.test(text)) return text;
  return (value < 0 ? '−' : '+') + text;
}
const to = (value: number, step: number): number => Math.round(value / step) * step;
/** Smaller differences in height are displayed in finer steps than heights, m. */
const FINE_TO = 300;

/** The greatest of 1, 2 and 5 times a power of ten up to `most`. */
function roundBelow(most: number): number {
  const power = 10 ** Math.floor(Math.log10(most));
  return ([5, 2].find(step => step * power <= most) ?? 1) * power;
}
/** Writes the longest round distance up to `most` metres, for the scale of a map. */
function scaleIn({ distance }: Units): (most: number) => { readonly metres: number; readonly text: string } {
  const [long, short] = distance === 'mi' ? ([MILE, FOOT] as const) : ([1000, 1] as const);
  return most => {
    const isLong = most >= long;
    const unit = isLong ? long : short;
    const value = roundBelow(most / unit);
    const shortName = distance === 'mi' ? 'ft' : 'm';
    return { metres: value * unit, text: `${value} ${isLong ? distance : shortName}` };
  };
}

/** Writes a height from `from` on in coarse steps, for a forecast several days ahead. Above a launch it is never rounded up. */
function roughHeightIn({ height }: Units): (m: number, from: number | null) => string {
  const [step, perMetre] = [ROUGH_HEIGHT_STEP[height], height === 'ft' ? FT : 1];
  return (m, from) => {
    const value = (m - (from ?? 0)) * perMetre;
    const rounded = from === null ? to(value, step) : Math.floor(value / step) * step;
    if (rounded === 0) return `<${step}`;
    return `~${from === null ? whole(rounded) : signed(rounded, whole)}`;
  };
}
export function formatter(units: Units) {
  const feet = units.height === 'ft';
  const height = (m: number): string => whole(feet ? to(m * FT, 50) : to(m, 10));
  const up = (m: number): string => {
    if (Math.abs(m) >= FINE_TO) return height(m);
    return whole(feet ? to(m * FT, 10) : to(m, 5));
  };
  const [windStep, climbStep] = [WIND_STEP[units.wind], CLIMB_STEP[units.climb]];
  const stepped = (value: number, step: number): string => (step < 1 ? value.toFixed(1) : String(to(value, step)));
  const wind = (ms: number): string => stepped(ms * PER_MS[units.wind], windStep);
  const gust = (ms: number): string =>
    stepped(Math.ceil((ms * PER_MS[units.wind]) / windStep - WIND_ROUNDING_EPSILON) * windStep, windStep);
  const climb = (ms: number): string => stepped(ms * CLIMB_PER_MS[units.climb], climbStep);
  const { factor: perDegree, offset: atZero } = DEGREES[units.temp];
  const degrees = (c: number): string => `${Math.round(c * perDegree + atZero)}°`;
  /** The time of day, from hours since any midnight. */
  const clock = (hours: number): string => {
    const minutes = Math.round((((hours % 24) + 24) % 24) * 60) % 1440;
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  };
  return {
    units,
    scale: scaleIn(units),
    /** The step in which speeds are displayed, m/s. */
    step: windStep / PER_MS[units.wind],
    /** The same for a forecast several days ahead, m/s. */
    roughStep: ROUGH_WIND_STEP[units.wind] / PER_MS[units.wind],
    /** What half a feather of a wind barb stands for, m/s. */
    halfFeather: HALF_FEATHER[units.wind] / PER_MS[units.wind],
    /** Steps of a dial: round numbers in the units of the pilot, m/s and m. */
    turns: {
      wind: (windStep < 1 ? 0.5 : windStep) / PER_MS[units.wind],
      climb: ((units.climb === 'm/s' ? 1 : 2) * climbStep) / CLIMB_PER_MS[units.climb],
      height: feet ? 100 / FT : 50,
      /** The step in which heights are displayed. */
      low: feet ? 50 / FT : 10
    },
    /** Height above the sea, without and with its unit. */
    height,
    altitude: (m: number): string => `${height(m)} ${units.height}`,
    /** Height above the sea on a scale that counts from `from`, m; null for the sea. */
    heightFrom: (m: number, from: number | null): string => (from === null ? height(m) : signed(m - from, height)),
    roughHeightFrom: roughHeightIn(units),
    /** Difference in height, in finer steps up to 300 m, without and with its unit. */
    up,
    rise: (m: number): string => `${up(m)} ${units.height}`,
    /** Short label for a narrow axis. */
    axis: (m: number): string => (feet ? `${Math.round((m * FT) / 1000)}k` : String(Math.round(m))),
    /** Round heights between `low` and `high` for an axis, at least `apart` from each other, m. */
    ticks: (low: number, high: number, apart: number): number[] => {
      const steps = TICKS[units.height].map(step => (feet ? step / FT : step));
      const every = steps.find(step => step >= apart) ?? steps.at(-1)!;
      const out: number[] = [];
      for (let z = Math.ceil((low + 1) / every) * every; z < high; z += every) out.push(z);
      return out;
    },
    /** Heights above a tow field for an axis, m. */
    lowTicks: LOW_HEIGHTS[units.height].map(value => (feet ? value / FT : value)),
    wind,
    /** Where a wind comes from, in words of the compass: `NNW`. */
    from: (bearing: number): string => compassPoint(bearing, 16),
    /** Rounded up like `displayedGustSpeed`, so it never reads below the forecast one. */
    gust,
    climb,
    climbRate: (ms: number): string => `${climb(ms)} ${units.climb}`,
    /** In coarse steps, for a forecast several days ahead. */
    roughClimb: (ms: number): string => `~${to(ms * CLIMB_PER_MS[units.climb], ROUGH_CLIMB_STEP[units.climb])}`,
    /** The mean motion of the air over a wide area: one digit below 1 m/s, and steps of 1 below 20 ft/min. */
    drift: (ms: number): string => {
      const value = ms * CLIMB_PER_MS[units.climb];
      if (units.climb === 'ft/min') return String(to(value, Math.abs(value) < 20 ? 1 : 10));
      return String(Number(Math.abs(value) < 1 ? value.toPrecision(1) : value.toFixed(1)));
    },
    /** With a decimal below 100. */
    distance: (m: number): string => {
      const far = m / (units.distance === 'mi' ? MILE : 1000);
      return `${far.toFixed(far < 99.95 ? 1 : 0)} ${units.distance}`;
    },
    /** Rain in mm/h, in every country. */
    rain: (rate: number): string => shownRain(rate).toFixed(1),
    /** A visibility, without its unit: rounded down. */
    sight: (m: number): string => {
      const far = m / (units.distance === 'mi' ? MILE : 1000);
      const step = SIGHT_STEPS.find(({ below }) => far < below)?.step ?? 5;
      return String(Number((Math.floor((far * 10) / (step * 10)) * step).toFixed(1)));
    },
    /** Without and with the letter of the unit. */
    degrees,
    temp: (c: number): string => `${degrees(c)}${units.temp.slice(1)}`,
    /** Round temperatures for the lines of a chart, °C, and their labels. The freezing level has a line of its own. `isMain`: every second one. */
    isotherms: Array.from({ length: 17 }, (_, i) => {
      const value = units.temp === '°F' ? (i - 4) * 10 : (i - 8) * 5;
      return { level: (value - atZero) / perDegree, text: `${value}°`, isMain: i % 2 === 0 };
    }).filter(({ level }) => Math.abs(level) > 2),
    /** A difference in temperature, with a decimal for small values. */
    warmer(c: number): string {
      const gain = c * perDegree;
      return `+${gain.toFixed(gain < 3 ? 1 : 0)}°`;
    },
    clock
  };
}
export type Format = ReturnType<typeof formatter>;
