/** The value of each layer at a place, in SI units. */
import type { FieldId } from '@av/feed';
import { HARD_LIMITS, metresPerUnit, toKmh } from '@av/pilot';
import { rises } from '@av/sky';
import { clamp, KMH, towards } from '@av/sky/math';
import { ORIGIN } from '../ground.ts';
import { dayAt, hourOfDay } from '../weather/days.ts';
import type { Weather } from '../weather/index.ts';
import { noise } from '../weather/random.ts';

/** Units to each side for the gradient, and height of the wind at a slope, m. */
const REACH = 3;
const OVER_SLOPE = 120;
/** Share of the updraft that becomes climb. */
const SOARS = 0.45;
/** Share of the motion that is left in the mean of a cell, and the strongest mean, m/s. */
const IN_MEAN = 0.4;
export const STRONGEST: Partial<Record<FieldId, number>> = { vertical: 1.5 };

/** Gradient to the east and to the south, m per m. Places of the sample are counted from its corner. */
function slopeAt(weather: Weather, x: number, y: number): readonly [east: number, south: number] {
  const across = metresPerUnit(ORIGIN[1] + y) * REACH * 2;
  return [
    (weather.ground(x + REACH, y) - weather.ground(x - REACH, y)) / across,
    (weather.ground(x, y + REACH) - weather.ground(x, y - REACH)) / across
  ];
}
/** Vertical component of the wind along the slope, m/s; negative downwards. */
function upslope(weather: Weather, x: number, y: number, above: number, t: number): number {
  const [slopeEast, slopeSouth] = slopeAt(weather, x, y);
  const [east, south] = weather.wind(x, y, weather.ground(x, y) + above, t);
  return (east * slopeEast + south * slopeSouth) / KMH;
}
const windSpeed = (weather: Weather, x: number, y: number, above: number, t: number): number =>
  Math.hypot(...weather.wind(x, y, weather.ground(x, y) + above, t));

type Value = (weather: Weather, x: number, y: number, t: number) => number;
export const VALUES: Readonly<Record<FieldId, Value>> = {
  climb(weather, x, y, t) {
    const [east, south] = slopeAt(weather, x, y);
    const [sunEast, sunNorth] = towards((hourOfDay(t) - 12) * 15 + 180);
    const sun = clamp(0.5 - (east * sunEast - south * sunNorth) * 1.1);
    const high = clamp((weather.ground(x, y) - 700) / 1500);
    return weather.climb(x, y, t) * (0.56 + 0.3 * sun + 0.3 * high);
  },
  top(weather, x, y, t) {
    if (!rises(weather.climb(x, y, t))) return 0;
    return weather.top(x, y, t) - 210 + 0.3 * clamp(weather.ground(x, y) - 900, 0, 1500);
  },
  rise: (weather, x, y, t) => Math.max(0, VALUES.top(weather, x, y, t) - weather.ground(x, y)),
  stars: (weather, x, y, t) => weather.stars(x, y, t),
  ridge(weather, x, y, t) {
    const isGale = windSpeed(weather, x, y, OVER_SLOPE, t) >= toKmh(HARD_LIMITS.wind);
    return isGale ? 0 : Math.max(0, upslope(weather, x, y, OVER_SLOPE, t) * SOARS);
  },
  vertical(weather, x, y, t) {
    const isWindy = windSpeed(weather, x, y, 400, t) >= 12;
    const lee = isWindy ? clamp(-upslope(weather, x, y, 400, t) * 0.3, 0, 2.6) : 0;
    const high = clamp((weather.ground(x, y) - weather.floor(x, y)) / 1150);
    return IN_MEAN * (weather.climb(x, y, t) * (-0.42 + 2 * high) - lee);
  },
  cape: (weather, x, y, t) => weather.cape(x, y, t),
  sight: (weather, x, y, t) => weather.sight(x, y, t) * 1000,
  gust(weather, x, y, t) {
    const speed = windSpeed(weather, x, y, 60, t);
    const aloft = windSpeed(weather, x, y, 750, t);
    const mixed = Math.max(speed * 1.15 + 2, speed * 0.8 + 3 * weather.climb(x, y, t));
    return (mixed + 0.35 * Math.max(0, aloft - 22) + weather.gustFront(x, y, t)) / KMH;
  },
  rain: (weather, x, y, t) => weather.rain(x, y, t),
  storm: (weather, x, y, t) => weather.storm(x, y, t),
  base: (weather, x, y, t) => (weather.cumulus(x, y, t) < 0.1 ? 0 : weather.base(x, y, t)),
  cover(weather, x, y, t) {
    const patches = 0.55 + 0.9 * noise(x / 26 - t * 0.35, y / 26 + t * 0.12, 3);
    return Math.max(weather.cumulus(x, y, t) * patches, weather.deck(x, y, t)?.cover ?? 0, dayAt(t).high * 0.75);
  },
  'low-cloud'(weather, x, y, t) {
    const deck = weather.deck(x, y, t);
    return deck && weather.ground(x, y) < deck.top + 40 ? deck.cover : 0;
  }
};
/** Layers of heights in which a lower value means "none": no thermals or no cumulus, m. */
export const HEIGHTS: ReadonlySet<FieldId> = new Set(['top', 'rise', 'base']);
export const MIN_HEIGHT = 100;
/** Layers that depend on slopes. */
export const SLOPES: ReadonlySet<FieldId> = new Set(['ridge', 'vertical', 'climb']);
