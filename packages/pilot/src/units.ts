/** Numbers in the units of the pilot. Every quantity has its own unit. */
import { isCalm } from '@av/sky';
import { FOOT, KMH, KNOTS } from '@av/sky/math';
import { pointName } from './geo.ts';
import type { Steps } from './limits.ts';

/** The units to choose from for each quantity. */
export const UNITS = {
  height: ['m', 'ft'],
  distance: ['km', 'mi'],
  wind: ['km/h', 'mph', 'kt', 'm/s'],
  climb: ['m/s', 'ft/min', 'kt'],
  temp: ['°C', '°F']
} as const;
export type Units = { readonly [Quantity in keyof typeof UNITS]: (typeof UNITS)[Quantity][number] };
export const METRIC: Units = { height: 'm', distance: 'km', wind: 'km/h', climb: 'm/s', temp: '°C' };
export const IMPERIAL: Units = { height: 'ft', distance: 'mi', wind: 'mph', climb: 'ft/min', temp: '°F' };

export const FT = 1 / FOOT;
export const MILE = 1609.344;
/** Square kilometres per square mile. */
const MILE_2 = 2.589988;
export const PER_MS: Record<Units['wind'], number> = { 'km/h': KMH, mph: 2.236936, kt: KNOTS, 'm/s': 1 };
export const CLIMB_PER_MS: Record<Units['climb'], number> = { 'm/s': 1, 'ft/min': FT * 60, kt: KNOTS };
export const DEGREES: Record<Units['temp'], { readonly factor: number; readonly offset: number }> = {
  '°C': { factor: 1, offset: 0 },
  '°F': { factor: 1.8, offset: 32 }
};
/** Displayed steps, in the units: of 1 or more, or of 0.1. */
const WIND_STEP: Record<Units['wind'], number> = { 'km/h': 1, mph: 1, kt: 1, 'm/s': 0.1 };
const CLIMB_STEP: Record<Units['climb'], number> = { 'm/s': 0.1, 'ft/min': 10, kt: 0.1 };
/** Round heights above a tow field, denser near the ground. */
const LOW_HEIGHTS: Record<Units['height'], readonly number[]> = {
  m: [100, 300, 500, 1000, 2000],
  ft: [300, 1000, 1500, 3000, 6000]
};
/** A visibility without the error of its encoding in the tiles, up to one percent too little, m. */
export const seen = (sight: number): number => 1.01 * sight;
/** Displayed steps of a visibility below a distance, km or miles. */
const SIGHT_STEPS = [
  { below: 2, step: 0.1 },
  { below: 5, step: 0.5 },
  { below: 10, step: 1 }
] as const;
/** With commas between thousands in every language. Unlimited airspace has no number. */
export const whole = (value: number): string =>
  Number.isFinite(value) ? String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '∞';
/** A number without its commas, for labels with little room. */
export const compact = (text: string): string => text.replaceAll(',', '');
/** With its sign, unless it is rounded to zero. The minus has the width of the plus. */
export function signed(value: number, format: (value: number) => string): string {
  const text = format(Math.abs(value));
  if (!/[1-9]/.test(text)) return text;
  return (value < 0 ? '−' : '+') + text;
}
const to = (value: number, step: number): number => Math.round(value / step) * step;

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

export function formatter(units: Units) {
  const feet = units.height === 'ft';
  const height = (m: number): string => whole(feet ? to(m * FT, 50) : to(m, 10));
  const up = (m: number): string => whole(feet ? to(m * FT, 10) : to(m, 5));
  const [windStep, climbStep] = [WIND_STEP[units.wind], CLIMB_STEP[units.climb]];
  const stepped = (value: number, step: number): string => (step < 1 ? value.toFixed(1) : String(to(value, step)));
  const wind = (ms: number): string => stepped(ms * PER_MS[units.wind], windStep);
  const climb = (ms: number): string => stepped(ms * CLIMB_PER_MS[units.climb], climbStep);
  const { factor: perDegree, offset: atZero } = DEGREES[units.temp];
  const degrees = (c: number): string => `${Math.round(c * perDegree + atZero)}°`;
  const clock = (hour: number): string => {
    const minutes = Math.round((((hour % 24) + 24) % 24) * 60) % 1440;
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  };
  return {
    units,
    scale: scaleIn(units),
    /** Displayed steps of speeds and climb rates, m/s. */
    steps: {
      wind: windStep / PER_MS[units.wind],
      climb: climbStep / CLIMB_PER_MS[units.climb]
    } satisfies Steps,
    /** Steps of a dial: round numbers in the units of the pilot, m/s and m. */
    turns: {
      wind: (windStep < 1 ? 0.5 : windStep) / PER_MS[units.wind],
      climb: ((units.climb === 'm/s' ? 1 : 2) * climbStep) / CLIMB_PER_MS[units.climb],
      height: feet ? 100 / FT : 50
    },
    /** Height above the sea, without and with its unit. */
    height,
    altitude: (m: number): string => `${height(m)} ${units.height}`,
    /** Difference in height in finer steps, without and with its unit. */
    up,
    rise: (m: number): string => `${up(m)} ${units.height}`,
    exact: (m: number): string => `${whole(feet ? m * FT : m)} ${units.height}`,
    /** Short label for a narrow axis. */
    axis: (m: number): string => (feet ? `${Math.round((m * FT) / 1000)}k` : String(Math.round(m))),
    /** Round heights between `low` and `high` for an axis: every 1,000 m or 3,000 ft. */
    ticks: (low: number, high: number): number[] => {
      const every = feet ? 3000 / FT : 1000;
      const out: number[] = [];
      for (let z = Math.ceil((low + 1) / every) * every; z < high; z += every) out.push(z);
      return out;
    },
    /** Heights above a tow field for an axis, m. */
    lowTicks: LOW_HEIGHTS[units.height].map(value => (feet ? value / FT : value)),
    wind,
    windFrom: (ms: number, from: number | null): string =>
      isCalm(ms) || from === null ? 'Calm' : `${pointName(from)} ${wind(ms)} ${units.wind}`,
    climb,
    climbRate: (ms: number): string => `${climb(ms)} ${units.climb}`,
    /** The mean motion of the air over a wide area: one digit below 1 m/s, and steps of 1 below 20 ft/min. */
    drift: (ms: number): string => {
      const value = ms * CLIMB_PER_MS[units.climb];
      if (units.climb === 'ft/min') return String(to(value, Math.abs(value) < 20 ? 1 : 10));
      return String(Number(Math.abs(value) < 1 ? value.toPrecision(1) : value.toFixed(1)));
    },
    distance: (m: number): string => {
      if (units.distance === 'mi') return `${m / MILE < 10 ? (m / MILE).toFixed(1) : Math.round(m / MILE)} mi`;
      return m < 950 ? `${to(m, 10)} m` : `${m < 9950 ? (m / 1000).toFixed(1) : Math.round(m / 1000)} km`;
    },
    /** Rain in mm/h, in every country. */
    rain: (rate: number): string => rate.toFixed(1),
    /** An area, from square kilometres. */
    area: (km2: number): string => (units.distance === 'mi' ? `${whole(km2 / MILE_2)} mi²` : `${whole(km2)} km²`),
    /** A visibility, without its unit: rounded down. */
    sight: (m: number): string => {
      const far = seen(m) / (units.distance === 'mi' ? MILE : 1000);
      const step = SIGHT_STEPS.find(({ below }) => far < below)?.step ?? 5;
      return String(Number((Math.floor(far / step) * step).toFixed(1)));
    },
    /** Without and with the letter of the unit. */
    degrees,
    temp: (c: number): string => `${degrees(c)}${units.temp.slice(1)}`,
    /** Round temperatures for the lines of a chart, °C, and their labels. */
    isotherms: Array.from({ length: 15 }, (_, i) => {
      const value = (i - 6) * (units.temp === '°F' ? 10 : 5) + (units.temp === '°F' ? 32 : 0);
      return { level: (value - atZero) / perDegree, text: `${value}°` };
    }).filter(({ level }) => level !== 0),
    /** A difference in temperature, with a decimal for small values. */
    warmer(c: number): string {
      const gain = c * perDegree;
      return `+${gain.toFixed(gain < 3 ? 1 : 0)}°`;
    },
    clock,
    duration: (minutes: number): string =>
      minutes < 59.5
        ? `${Math.round(minutes)} min`
        : `${Math.floor(Math.round(minutes) / 60)} h ${String(Math.round(minutes) % 60).padStart(2, '0')}`
  };
}
export type Format = ReturnType<typeof formatter>;
