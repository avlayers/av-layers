/** What each layer of the map says at a place, in SI units. */
import type { FieldId } from '@av/feed';
import { metresPerUnit, MOST, toKmh } from '@av/pilot';
import { clamp, KMH } from '@av/sky/math';
import { dayAt, hourOfDay } from '../weather/days.ts';
import type { Weather } from '../weather/index.ts';
import { noise } from '../weather/random.ts';

/** Units to each side for the slope, and height of the wind that blows up it, m. */
const REACH = 3;
const OVER_SLOPE = 120;
/** Share of the rising air a glider gets out of it. */
const SOARS = 0.45;
/** Cloud that covers more than this is a layer with a base. */
const CLOSED = 0.35;

/** Metres up for a metre to the east and to the south. */
function slopeAt(weather: Weather, x: number, y: number): readonly [east: number, south: number] {
  const across = metresPerUnit(y) * REACH * 2;
  return [
    (weather.ground(x + REACH, y) - weather.ground(x - REACH, y)) / across,
    (weather.ground(x, y + REACH) - weather.ground(x, y - REACH)) / across
  ];
}
/** How fast the wind at a height climbs the slope, m/s; below 0 it blows down. */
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
    const azimuth = ((hourOfDay(t) - 12) * 15 + 180) / 57.3;
    const sun = clamp(0.5 - (east * Math.sin(azimuth) - south * Math.cos(azimuth)) * 1.1);
    const high = clamp((weather.ground(x, y) - 700) / 1500);
    return weather.climb(x, y, t) * (0.56 + 0.3 * sun + 0.3 * high);
  },
  top(weather, x, y, t) {
    if (weather.climb(x, y, t) < 0.25) return 0;
    return weather.top(x, y, t) - 210 + 0.3 * clamp(weather.ground(x, y) - 900, 0, 1500);
  },
  stars(weather, x, y, t) {
    const climb = weather.climb(x, y, t);
    if (weather.storm(x, y, t) >= 2 || climb < 0.3) return 0;
    const room = clamp((weather.top(x, y, t) - weather.ground(x, y)) / 2300);
    return (Math.min(1, climb / 3.4) * 0.6 + room * 0.4) * 4.7;
  },
  ridge(weather, x, y, t) {
    const isGale = windSpeed(weather, x, y, OVER_SLOPE, t) >= toKmh(MOST.wind);
    return isGale ? 0 : Math.max(0, upslope(weather, x, y, OVER_SLOPE, t) * SOARS);
  },
  vertical(weather, x, y, t) {
    const isWindy = windSpeed(weather, x, y, 400, t) >= 12;
    const lee = isWindy ? clamp(-upslope(weather, x, y, 400, t) * 0.3, 0, 2.6) : 0;
    const high = clamp((weather.ground(x, y) - weather.floor(x, y)) / 1150);
    return weather.climb(x, y, t) * (-0.42 + 2 * high) - lee;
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
  base(weather, x, y, t) {
    const deck = weather.deck(x, y, t);
    if (deck && deck.cover > CLOSED) return deck.base;
    return weather.cumulus(x, y, t) < 0.1 ? 0 : weather.base(x, y, t);
  },
  cover(weather, x, y, t) {
    const patches = 0.55 + 0.9 * noise(x / 26 - t * 0.35, y / 26 + t * 0.12, 3);
    return Math.max(weather.cumulus(x, y, t) * patches, weather.deck(x, y, t)?.cover ?? 0, dayAt(t).high * 0.75);
  },
  'low-cloud'(weather, x, y, t) {
    const deck = weather.deck(x, y, t);
    return deck && weather.ground(x, y) < deck.top + 40 ? deck.cover : 0;
  }
};
/** Layers of heights, where a value below this means "none here": no thermals, no cumulus, m. */
export const HEIGHTS: ReadonlySet<FieldId> = new Set(['top', 'base']);
export const LEAST_HEIGHT = 100;
/** Layers that follow the slopes. */
export const SLOPES: ReadonlySet<FieldId> = new Set(['ridge', 'vertical', 'climb']);
